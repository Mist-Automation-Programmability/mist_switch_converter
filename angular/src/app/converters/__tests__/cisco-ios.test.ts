import { describe, expect, it } from 'vitest';
import { configuredPorts, convert, convertWith, dedent, endpoints, ios, logsOf, missingNetworks, portConfig, switchRule, usageFor, usageOfPort, vlanIds } from './support/harness';

const VLANS = { 1: 'default', 10: 'USERS', 20: 'VOICE', 30: 'PRINTERS', 99: 'MGMT' };

describe('Cisco IOS: reading a file', () => {
  it('recognises a running configuration and reports it as converted', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n!', { vlans: VLANS }));

    expect(result.files[0]).toMatchObject({ format: 'Cisco', success_config: true });
    expect(result.errors).toEqual([]);
  });

  it('gives the same template for Windows (CRLF) and Unix (LF) line endings', async () => {
    const text = ios(
      `
      ip name-server 10.0.0.53
      ip dhcp snooping vlan 10,20
      ip dhcp snooping
      !
      interface GigabitEthernet1/0/1
       description User port
       switchport access vlan 10
       switchport mode access
       switchport voice vlan 20
      !
      interface GigabitEthernet1/0/2
       switchport trunk native vlan 99
       switchport trunk allowed vlan 10,20
       switchport mode trunk
      !
      interface Vlan99
       ip address 10.99.0.11 255.255.255.0
      !
      radius server ISE1
       address ipv4 10.0.0.80 auth-port 1812 acct-port 1813
      !
      logging host 10.0.0.60 transport tcp port 1514
      `,
      { vlans: VLANS },
    );

    const unix = await convert(text);
    const windows = await convert(text.replace(/\n/g, '\r\n'));

    expect(windows.template).toEqual(unix.template);
  });

  it('a file with a VLAN table is not flagged "No VLAN database found" (A10)', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n switchport access vlan 10\n!', { vlans: VLANS }));

    expect(vlanIds(result)).toMatchObject({ users: 10 }); // the table was found and read...
    expect(result.files[0].success_vlan).toBe(true); // ...so the file must not be flagged
    expect(logsOf(result, 'warning', 'error')).toEqual([]);
  });
});

describe('Cisco IOS: VLANs', () => {
  it('turns the names of "show vlan brief" into networks and ignores VLANs 1002 to 1005', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n!', { vlans: VLANS }));

    expect(vlanIds(result)).toEqual({ default: 1, users: 10, voice: 20, printers: 30, mgmt: 99 });
  });

  it('writes network names in lower case with "_" in place of "-"', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n switchport access vlan 40\n!', { vlans: { 40: 'Guest-WiFi' } }));

    expect(vlanIds(result)).toEqual({ guest_wifi: 40 });
  });

  it('reads the subnet of a VLAN from its SVI', async () => {
    const result = await convert(
      ios(
        `
        interface Vlan10
         ip address 10.1.10.1 255.255.255.0
        !
        interface Vlan20
         ip address 10.1.20.129 255.255.255.128
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(result.template.networks['users']).toEqual({ vlan_id: '10', subnet: '10.1.10.0/24' });
    expect(result.template.networks['voice']).toEqual({ vlan_id: '20', subnet: '10.1.20.128/25' });
    expect(result.template.networks['printers']).toEqual({ vlan_id: '30', subnet: null });
  });

  it('keeps the primary subnet of an SVI with a secondary address and warns about it', async () => {
    const result = await convert(
      ios(
        `
        interface Vlan10
         ip address 10.2.10.1 255.255.255.0 secondary
         ip address 10.1.10.1 255.255.255.0
        !
        `,
        { vlans: VLANS },
      ),
    );

    // A running configuration prints the secondary addresses first.
    expect(result.template.networks['users'].subnet).toBe('10.1.10.0/24');
    expect(logsOf(result, 'warning').join('\n')).toContain('VLAN 10 has multiple subnets (10.1.10.0/24, 10.2.10.0/24)');
  });

  it('names a VLAN "vlan<id>" when only a port or an SVI mentions it', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport access vlan 50
         switchport mode access
        !
        interface Vlan60
         ip address 10.1.60.1 255.255.255.0
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ vlan50: 50, vlan60: 60 });
    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBe('vlan50');
  });

  it('prefers the name of the VLAN table to the description of the SVI', async () => {
    const result = await convert(
      ios(
        `
        interface Vlan10
         description Users gateway
         ip address 10.1.10.1 255.255.255.0
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(vlanIds(result)).toMatchObject({ users: 10 });
    expect(Object.keys(result.template.networks)).not.toContain('users_gateway');
  });

  it('uses the description of the SVI as network name when the file has no VLAN table', async () => {
    const result = await convert(
      ios(`
        interface Vlan10
         description Users gateway
         ip address 10.1.10.1 255.255.255.0
        !
      `),
    );

    expect(result.template.networks).toEqual({ users_gateway: { vlan_id: '10', subnet: '10.1.10.0/24' } });
  });

  it('reads the VLANs that follow a port list wrapped over several lines (A1)', async () => {
    const result = await convert(
      [
        'sw1#show vlan brief',
        '',
        'VLAN Name                             Status    Ports',
        '---- -------------------------------- --------- -------------------------------',
        '1    default                          active    Gi1/0/20, Gi1/0/21, Gi1/0/22',
        '                                                Gi1/0/23, Gi1/0/24, Te1/1/3',
        '10   USERS                            active    Gi1/0/1, Gi1/0/2',
        '20   VOICE                            active    Gi1/0/1, Gi1/0/2',
        '',
        ios('interface GigabitEthernet1/0/1\n switchport access vlan 10\n!'),
      ].join('\n'),
    );

    expect(vlanIds(result)).toEqual({ default: 1, users: 10, voice: 20 });
  });

  it('reads the VLAN names of the running configuration: "vlan 10" followed by " name users" (A14)', async () => {
    // A capture that only holds "show running-config" has no VLAN table: the names are in these blocks.
    const result = await convert(
      ios(`
        vlan 10
         name USERS
        !
        vlan 20
         name VOICE
        !
        vlan 30,40-41
        !
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         switchport mode access
         switchport voice vlan 20
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ users: 10, voice: 20, vlan30: 30, vlan40: 40, vlan41: 41 });
    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ port_network: 'users', voip_network: 'voice' });
    expect(result.files[0].success_vlan).toBe(true);
  });

  it('reads the other commands of a VLAN block without losing its name (A14)', async () => {
    const result = await convert(
      ios(`
        vlan 10
         name USERS
         private-vlan primary
        vlan 20
         state active
         name VOICE
        vlan 1002
         name legacy
        !
        vlan internal allocation policy ascending
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ users: 10, voice: 20 });
  });

  it('gives one network to a VLAN that is in the VLAN table and in the running configuration (A14)', async () => {
    const result = await convert(
      ios(
        `
        vlan 10
         name USERS
        !
        vlan 20
         name Phones
        !
        `,
        { vlans: { 10: 'USERS', 20: 'VOICE' } },
      ),
    );

    // The table comes first in the capture, so its name is the one that is used.
    expect(vlanIds(result)).toEqual({ users: 10, voice: 20 });
  });

  it('names a VLAN that is declared without name after the description of its SVI (A14)', async () => {
    const result = await convert(
      ios(`
        vlan 10,20
        !
        interface Vlan10
         description Users gateway
         ip address 10.1.10.1 255.255.255.0
        !
      `),
    );

    expect(result.template.networks).toEqual({
      users_gateway: { vlan_id: '10', subnet: '10.1.10.0/24' },
      vlan20: { vlan_id: '20', subnet: null },
    });
  });

  it('keeps a VLAN that is declared without name on the ports that use it (A14)', async () => {
    const result = await convert(
      ios(`
        vlan 30
        !
        interface GigabitEthernet1/0/1
         switchport access vlan 30
         switchport mode access
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ vlan30: 30 });
    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBe('vlan30');
  });

  it('uses the name that another file gives to a VLAN declared without name (A14)', async () => {
    const result = await convert(
      { name: 'sw1.txt', text: ios('vlan 30\n!\ninterface GigabitEthernet1/0/1\n switchport access vlan 30\n!', { hostname: 'sw1' }) },
      { name: 'sw2.txt', text: ios('vlan 30\n name PRINTERS\n!', { hostname: 'sw2' }) },
    );

    expect(vlanIds(result)).toEqual({ printers: 30 });
    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBe('printers');
  });

  it('reads the VLAN names of a configuration script, where the commands are not indented (A14)', async () => {
    const result = await convert(['configure terminal', '!', 'hostname sw1', 'vlan 10', 'name USERS', 'vlan 20', 'name VOICE', 'exit', '!', 'end', ''].join('\n'));

    expect(vlanIds(result)).toEqual({ users: 10, voice: 20 });
  });

  it('keeps a VLAN that is only known from an SVI without description on the ports that use it (A15)', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport access vlan 60
         switchport mode access
        !
        interface GigabitEthernet1/0/2
         switchport trunk native vlan 60
         switchport trunk allowed vlan 10,60
         switchport mode trunk
        !
        interface Vlan60
         ip address 10.1.60.1 255.255.255.0
        !
        `,
        { vlans: { 10: 'USERS' } },
      ),
    );

    expect(vlanIds(result)).toEqual({ users: 10, vlan60: 60 });
    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBe('vlan60');
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ port_network: 'vlan60', networks: ['users', 'vlan60'] });
  });

  it('uses the description of the SVI on the ports when the description comes after the address (A15)', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport access vlan 60
         switchport mode access
        !
        interface Vlan60
         ip address 10.1.60.1 255.255.255.0
         description Cameras
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ cameras: 60 });
    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBe('cameras');
  });

  it('removes the decoration of an SVI description ("*** Users ***") from the network name', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport access vlan 60
         switchport mode access
        !
        interface Vlan60
         description *** Users / floor 2 ***
         ip address 10.1.60.1 255.255.255.0
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ users_floor_2: 60 });
  });
});

describe('Cisco IOS: access ports', () => {
  it('converts the access VLAN and the voice VLAN', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         switchport mode access
         switchport voice vlan 20
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({
      mode: 'access',
      port_network: 'users',
      voip_network: 'voice',
      all_networks: false,
      networks: [],
    });
  });

  it('puts a port without "switchport access vlan" in the network of VLAN 1', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n switchport mode access\n!', { vlans: VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'access', port_network: 'default' });
  });

  it('a port in VLAN 1 has a network even when the file has no VLAN table (A11)', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n switchport mode access\n!'));

    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBeDefined();
  });

  it('converts shutdown, PoE, QoS, speed and duplex', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         shutdown
        !
        interface GigabitEthernet1/0/2
         power inline never
        !
        interface GigabitEthernet1/0/3
         auto qos voip cisco-phone
        !
        interface GigabitEthernet1/0/4
         speed 100
         duplex full
        !
        interface GigabitEthernet1/0/5
         speed 1000
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ disabled: true, poe_disabled: false, enable_qos: false });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ disabled: false, poe_disabled: true });
    expect(usageFor(result, 'GigabitEthernet1/0/3')).toMatchObject({ enable_qos: true });
    expect(usageFor(result, 'GigabitEthernet1/0/4')).toMatchObject({ speed: '100m', duplex: 'full', disable_autoneg: true });
    expect(usageFor(result, 'GigabitEthernet1/0/5')).toMatchObject({ speed: '1g', duplex: 'auto', disable_autoneg: false });
  });

  it('converts 802.1X, 802.1X with MAC authentication, and MAC authentication alone', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         authentication port-control auto
         dot1x pae authenticator
        !
        interface GigabitEthernet1/0/2
         authentication port-control auto
         mab
         dot1x pae authenticator
        !
        interface GigabitEthernet1/0/3
         authentication port-control auto
         mab
        !
        interface GigabitEthernet1/0/4
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ port_auth: 'dot1x', enable_mac_auth: false, mac_auth_only: false });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ port_auth: 'dot1x', enable_mac_auth: true, mac_auth_only: false });
    expect(usageFor(result, 'GigabitEthernet1/0/3')).toMatchObject({ port_auth: 'dot1x', enable_mac_auth: true, mac_auth_only: true });
    expect(usageFor(result, 'GigabitEthernet1/0/4').port_auth).toBeUndefined();
  });

  it('marks a port with "spanning-tree portfast" as an STP edge port', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n spanning-tree portfast\n!'));

    expect(usageFor(result, 'GigabitEthernet1/0/1').stp_edge).toBe(true);
  });

  it('does not mark a port without "spanning-tree portfast" as an STP edge port (A3)', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         description Uplink
         switchport mode trunk
        !
        interface GigabitEthernet1/0/2
         description User
         switchport access vlan 10
         switchport mode access
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').stp_edge).toBe(false);
    expect(usageFor(result, 'GigabitEthernet1/0/2').stp_edge).toBe(false);
  });

  it('reads the variants of "spanning-tree portfast" on a port', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         spanning-tree portfast edge
        !
        interface GigabitEthernet1/0/2
         switchport mode trunk
         spanning-tree portfast edge trunk
        !
        interface GigabitEthernet1/0/3
         switchport mode trunk
         spanning-tree portfast trunk
        !
        interface GigabitEthernet1/0/4
         spanning-tree portfast disable
        !
        interface GigabitEthernet1/0/5
         switchport mode trunk
         spanning-tree portfast network
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').stp_edge).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/2').stp_edge).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/3').stp_edge).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/4').stp_edge).toBe(false);
    expect(usageFor(result, 'GigabitEthernet1/0/5').stp_edge).toBe(false);
  });

  it('marks a port with "spanning-tree bpduguard enable" as an STP edge port', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n spanning-tree bpduguard enable\n!'));

    expect(usageFor(result, 'GigabitEthernet1/0/1').stp_edge).toBe(true);
  });

  it.each(['spanning-tree portfast default', 'spanning-tree portfast edge default'])(
    'applies the global "%s" to access ports only',
    async (globalCommand) => {
      const result = await convert(
        ios(`
          ${globalCommand}
          spanning-tree portfast edge bpduguard default
          !
          interface GigabitEthernet1/0/1
           description User
           switchport access vlan 10
           switchport mode access
          !
          interface GigabitEthernet1/0/2
           description Unmanaged switch
           switchport access vlan 10
           switchport mode access
           spanning-tree portfast disable
          !
          interface GigabitEthernet1/0/3
           description Uplink
           switchport mode trunk
          !
        `),
      );

      expect(usageFor(result, 'GigabitEthernet1/0/1').stp_edge).toBe(true);
      expect(usageFor(result, 'GigabitEthernet1/0/2').stp_edge).toBe(false);
      expect(usageFor(result, 'GigabitEthernet1/0/3').stp_edge).toBe(false);
    },
  );

  it('does not carry the global "spanning-tree portfast default" of one file over to the next file', async () => {
    const result = await convert(
      ios('spanning-tree portfast default\n!\ninterface GigabitEthernet1/0/1\n description User\n!', { hostname: 'sw1' }),
      ios('interface GigabitEthernet1/0/1\n description Camera\n!', { hostname: 'sw2' }),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1', 'sw1').stp_edge).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/1', 'sw2').stp_edge).toBe(false);
  });

  it('keeps the voice VLAN of a port when the file has no VLAN table (A20)', async () => {
    // Like the access VLAN, the voice VLAN gets a network named after its id.
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         switchport mode access
         switchport voice vlan 20
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ port_network: 'vlan10', voip_network: 'vlan20' });
    expect(vlanIds(result)).toEqual({ vlan10: 10, vlan20: 20 });
  });

  it('creates no network for "switchport voice vlan dot1p", "none" or "untagged" (A20)', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         switchport voice vlan dot1p
        !
        interface GigabitEthernet1/0/2
         switchport access vlan 10
         switchport voice vlan none
        !
        interface GigabitEthernet1/0/3
         switchport access vlan 10
         switchport voice vlan untagged
        !
      `),
    );

    expect(vlanIds(result)).toEqual({ vlan10: 10 });
    expect(usageFor(result, 'GigabitEthernet1/0/1').voip_network).toBeUndefined();
  });

  it('converts port security into mac_limit: the given maximum, or 1 as on the switch', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         switchport mode access
         switchport port-security maximum 3
         switchport port-security
        !
        interface GigabitEthernet1/0/2
         switchport access vlan 10
         switchport mode access
         switchport port-security
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').mac_limit).toBe(3);
    expect(usageFor(result, 'GigabitEthernet1/0/2').mac_limit).toBe(1);
  });

  it('a maximum without "switchport port-security" limits nothing, as on the switch', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         switchport mode access
         switchport port-security maximum 3
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').mac_limit).toBe(0);
  });

});

describe('Cisco IOS: storm control', () => {
  const port = (...settings: string[]): string => ['interface GigabitEthernet1/0/1', ' switchport access vlan 10', ' switchport mode access', ...settings.map((setting) => ` ${setting}`), '!'].join('\n');

  it('converts "storm-control <traffic> level <percent>" into storm_control', async () => {
    const result = await convert(ios(port('storm-control broadcast level 10.00 5.00', 'storm-control multicast level 10.00'), { vlans: VLANS }));

    // Unknown unicast is not limited on the switch: Mist is told not to limit it.
    expect(usageFor(result, 'GigabitEthernet1/0/1').storm_control).toEqual({ no_broadcast: false, no_multicast: false, no_registered_multicast: false, no_unknown_unicast: true, percentage: 10 });
    expect(logsOf(result, 'warning')).toEqual([]);
  });

  it('converts "storm-control action shutdown" into disable_port', async () => {
    const result = await convert(ios(port('storm-control unicast level 2.50', 'storm-control action shutdown', 'storm-control action trap'), { vlans: VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1').storm_control).toEqual({ no_broadcast: true, no_multicast: true, no_registered_multicast: true, no_unknown_unicast: false, percentage: 3, disable_port: true });
  });

  it('reads the abbreviated command and "unknown-unicast"', async () => {
    const result = await convert(ios(port('storm-control broad level 0.20', 'storm-control unknown-unicast level 0.20'), { vlans: VLANS }));

    // A level under 1 % is not rounded to 0, which would block the traffic.
    expect(usageFor(result, 'GigabitEthernet1/0/1').storm_control).toMatchObject({ no_broadcast: false, no_multicast: true, no_unknown_unicast: false, percentage: 1 });
  });

  it('keeps the highest level when the kinds of traffic have different levels, with a warning', async () => {
    const result = await convert(ios(port('storm-control broadcast level 5.00', 'storm-control multicast level 20.00'), { vlans: VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1').storm_control?.percentage).toBe(20);
    expect(logsOf(result, 'warning').join('\n')).toContain('the highest one is kept on GigabitEthernet1/0/1');
  });

  it('leaves out a level in bits or packets per second, with a warning', async () => {
    const result = await convert(ios(port('storm-control broadcast level bps 10m', 'storm-control multicast level pps 500'), { vlans: VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1')).not.toHaveProperty('storm_control');
    expect(logsOf(result, 'warning').join('\n')).toContain('Mist takes a percentage: left out on GigabitEthernet1/0/1');
  });

  it('a port without storm control has no storm_control', async () => {
    const result = await convert(ios(port(), { vlans: VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1')).not.toHaveProperty('storm_control');
  });
});

describe('Cisco IOS: DHCP snooping trust', () => {
  const ports = (snooping: string): string => `
    ${snooping}
    ip dhcp snooping
    interface GigabitEthernet1/0/1
     switchport access vlan 10
    !
    interface GigabitEthernet1/0/2
     switchport access vlan 10
     ip dhcp snooping trust
    !
    interface GigabitEthernet1/0/3
     switchport mode trunk
     ip dhcp snooping trust
    !
    interface GigabitEthernet1/0/4
     switchport mode trunk
    !
  `;

  it('converts "ip dhcp snooping trust" into allow_dhcpd', async () => {
    const result = await convert(ios(ports('ip dhcp snooping vlan 10'), { vlans: VLANS }));

    // An access port is not trusted unless it says so: nothing to write for it.
    expect(usageFor(result, 'GigabitEthernet1/0/1')).not.toHaveProperty('allow_dhcpd');
    expect(usageFor(result, 'GigabitEthernet1/0/2').allow_dhcpd).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/3').allow_dhcpd).toBe(true);
  });

  it('with DHCP snooping, a trunk without "ip dhcp snooping trust" is not trusted, with a warning', async () => {
    const result = await convert(ios(ports('ip dhcp snooping vlan 10'), { vlans: VLANS }));

    // A Juniper switch trusts every trunk unless it is told otherwise.
    expect(usageFor(result, 'GigabitEthernet1/0/4').allow_dhcpd).toBe(false);
    expect(logsOf(result, 'warning').join('\n')).toContain('DHCP servers are refused on it on GigabitEthernet1/0/4');
  });

  it('without DHCP snooping, a trunk says nothing about DHCP', async () => {
    const result = await convert(ios(ports('!'), { vlans: VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/4')).not.toHaveProperty('allow_dhcpd');
    expect(logsOf(result, 'warning')).toEqual([]);
  });

  it('a link aggregation is trusted when one of its members is', async () => {
    const result = await convert(
      ios(
        `
        ip dhcp snooping
        ip dhcp snooping vlan 10
        interface Port-channel1
         switchport mode trunk
        !
        interface GigabitEthernet1/0/1
         switchport mode trunk
         ip dhcp snooping trust
         channel-group 1 mode active
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'Port-channel1').allow_dhcpd).toBe(true);
    expect(logsOf(result, 'warning')).toEqual([]);
  });
});

describe('Cisco IOS: 802.1X options of a port', () => {
  const DOT1X_VLANS = { 10: 'USERS', 40: 'QUARANTINE', 50: 'CRITICAL' };
  const port = (...settings: string[]): string =>
    ['interface GigabitEthernet1/0/1', ' switchport access vlan 10', ' switchport mode access', ' authentication port-control auto', ' dot1x pae authenticator', ...settings.map((setting) => ` ${setting}`), '!'].join('\n');

  it('adds none of the optional settings to a port usage that does not need them', async () => {
    const result = await convert(ios(port(), { vlans: DOT1X_VLANS }));

    const usage = usageFor(result, 'GigabitEthernet1/0/1');
    expect(usage.port_auth).toBe('dot1x');
    expect(Object.keys(usage)).not.toEqual(expect.arrayContaining(['allow_multiple_supplicants']));
    expect(usage).not.toHaveProperty('reauth_interval');
    expect(usage).not.toHaveProperty('server_fail_network');
    expect(usage).not.toHaveProperty('server_reject_network');
  });

  it('converts "authentication host-mode multi-auth" into allow_multiple_supplicants', async () => {
    const result = await convert(ios(port('authentication host-mode multi-auth'), { vlans: DOT1X_VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1').allow_multiple_supplicants).toBe(true);
  });

  it('converts "authentication timer reauthenticate <seconds>" into reauth_interval', async () => {
    const result = await convert(ios(port('authentication periodic', 'authentication timer reauthenticate 7200'), { vlans: DOT1X_VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1').reauth_interval).toBe(7200);
  });

  it('converts "authentication event fail action authorize vlan <id>" into server_reject_network', async () => {
    const result = await convert(ios(port('authentication event fail action authorize vlan 40'), { vlans: DOT1X_VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1').server_reject_network).toBe('quarantine');
  });

  it('converts "authentication event server dead action authorize vlan <id>" into server_fail_network', async () => {
    const result = await convert(ios(port('authentication event server dead action authorize vlan 50'), { vlans: DOT1X_VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1').server_fail_network).toBe('critical');
  });

  it('creates the network of a fail or server-dead VLAN that the VLAN list does not have', async () => {
    const result = await convert(ios(port('authentication event fail action authorize vlan 41', 'authentication event server dead action authorize vlan 51'), { vlans: DOT1X_VLANS }));

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ server_reject_network: 'vlan41', server_fail_network: 'vlan51' });
    expect(missingNetworks(result)).toEqual([]);
  });
});

describe('Cisco IOS: trunk ports', () => {
  it('converts the native VLAN and the allowed VLANs, ranges included', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport trunk native vlan 99
         switchport trunk allowed vlan 10,20,30
         switchport mode trunk
        !
        interface GigabitEthernet1/0/2
         switchport trunk allowed vlan 10,100-102
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({
      mode: 'trunk',
      port_network: 'mgmt',
      networks: ['users', 'voice', 'printers'],
      all_networks: false,
    });
    expect(usageFor(result, 'GigabitEthernet1/0/2').networks).toEqual(['users', 'vlan100', 'vlan101', 'vlan102']);
    expect(usageFor(result, 'GigabitEthernet1/0/2').port_network).toBeUndefined();
    expect(vlanIds(result)).toMatchObject({ vlan100: 100, vlan101: 101, vlan102: 102 });
  });

  it('allows all networks on a trunk without an allowed VLAN list', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n switchport mode trunk\n!'));

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'trunk', all_networks: true, networks: [] });
  });

  it('"switchport trunk allowed vlan add" extends the list of allowed VLANs (A2)', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport trunk allowed vlan 10,20
         switchport trunk allowed vlan add 30,99
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').networks).toEqual(['users', 'voice', 'printers', 'mgmt']);
    expect(vlanIds(result)).toEqual({ default: 1, users: 10, voice: 20, printers: 30, mgmt: 99 });
  });

  it('"switchport trunk allowed vlan none" allows no VLAN and creates no network (A2)', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport trunk allowed vlan none
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ networks: [], all_networks: false });
    expect(Object.keys(result.template.networks)).not.toContain('vlannone');
  });

  it('a port in "switchport mode dynamic auto" gets a mode that Mist knows (A8)', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n switchport mode dynamic auto\n!'));

    expect(['access', 'trunk']).toContain(usageFor(result, 'GigabitEthernet1/0/1').mode);
  });

  it('allows all networks on a trunk whose list is every VLAN id, "1-4094", and creates no network for it (A16)', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport trunk allowed vlan 1-4094
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'trunk', all_networks: true, networks: [] });
    expect(vlanIds(result)).toEqual({ default: 1, users: 10, voice: 20, printers: 30, mgmt: 99 });
  });

  it('turns a wide range of allowed VLANs into the VLANs of the switch that are in it (A16)', async () => {
    // A range of 100 ids or less still gives one network per id: see the first test of this block.
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         switchport trunk allowed vlan 2-4094
         switchport mode trunk
        !
        interface GigabitEthernet1/0/2
         switchport trunk allowed vlan 30,90-1000
         switchport mode trunk
        !
        interface GigabitEthernet1/0/3
         switchport trunk allowed vlan 2000-3000
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ all_networks: false, networks: ['users', 'voice', 'printers', 'mgmt'] });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ all_networks: false, networks: ['printers', 'mgmt'] });
    // The switch has no VLAN between 2000 and 3000: the trunk carries nothing, it is not opened to every network.
    expect(usageFor(result, 'GigabitEthernet1/0/3')).toMatchObject({ all_networks: false, networks: [] });
    expect(vlanIds(result)).toEqual({ default: 1, users: 10, voice: 20, printers: 30, mgmt: 99 });
  });

  it('finds the VLANs of a wide range in a file without VLAN table: "vlan" blocks, SVIs and the VLANs of the ports (A16)', async () => {
    const result = await convert(
      ios(`
        vlan 10
         name USERS
        !
        vlan 300
        !
        interface Port-channel1
         switchport trunk allowed vlan 2-4094
         switchport mode trunk
        !
        interface TenGigabitEthernet1/1/1
         channel-group 1 mode active
        !
        interface GigabitEthernet1/0/1
         switchport access vlan 20
         switchport mode access
         switchport voice vlan 40
        !
        interface GigabitEthernet1/0/2
         switchport trunk native vlan 50
         switchport trunk allowed vlan 60,70-71
         switchport mode trunk
        !
        interface Vlan99
         ip address 10.1.99.1 255.255.255.0
        !
      `),
    );

    // The port-channel comes first in the file and still gets the VLANs that the ports after it use.
    expect(usageFor(result, 'Port-channel1').networks).toEqual(['users', 'vlan20', 'vlan40', 'vlan50', 'vlan60', 'vlan70', 'vlan71', 'vlan99', 'vlan300']);
    expect(Object.keys(result.template.networks)).toHaveLength(9);
  });

  it('does not put the VLANs of another file in a wide range (A16)', async () => {
    const trunk = 'interface GigabitEthernet1/0/1\n switchport trunk allowed vlan 2-4094\n switchport mode trunk\n!';
    const result = await convert(
      { name: 'sw1.txt', text: ios(trunk, { hostname: 'sw1', vlans: { 10: 'USERS' } }) },
      { name: 'sw2.txt', text: ios(trunk, { hostname: 'sw2', vlans: { 10: 'USERS', 50: 'LAB' } }) },
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1', 'sw1').networks).toEqual(['users']);
    expect(usageFor(result, 'GigabitEthernet1/0/1', 'sw2').networks).toEqual(['users', 'lab']);
  });

  it('reports a routed port ("no switchport") and does not convert it', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         description Link to the router
         no switchport
         ip address 10.0.0.1 255.255.255.252
        !
        interface GigabitEthernet1/0/2
         switchport access vlan 10
         switchport mode access
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/1']);
    expect(logsOf(result, 'warning')).toEqual(['Interface GigabitEthernet1/0/1: routed port ("no switchport"), not converted']);
    // The subnet of a routed port is not the subnet of a VLAN.
    expect(Object.values(result.template.networks).map((network) => network.subnet)).not.toContain('10.0.0.0/30');
  });
});

describe('Cisco IOS: switch rule and port names', () => {
  it('creates one switch rule per device, matched on the hostname', async () => {
    const result = await convert(ios('interface GigabitEthernet1/0/1\n!', { hostname: 'sw-floor1' }));

    expect(result.template.switch_matching.enabled).toBe(true);
    expect(switchRule(result)).toMatchObject({ name: 'sw-floor1', 'match_name[0:9]': 'sw-floor1' });
  });

  it('assigns the port usage and the description to the port', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         description Reception desk
         switchport access vlan 10
        !
      `),
    );

    expect(portConfig(result, 'ge-0/0/0')).toEqual({ key: 'ge-0/0/0', usage: 'reception_desk', description: 'Reception desk' });
    expect(Object.keys(result.template.port_usages)).toEqual(['reception_desk']);
  });

  it('translates Cisco port names: member 1 becomes FPC 0 and port 1 becomes port 0', async () => {
    const result = await convert(
      ios(`
        interface FastEthernet0/1
        !
        interface GigabitEthernet0/2
        !
        interface GigabitEthernet1/0/1
        !
        interface GigabitEthernet2/0/48
        !
        interface TenGigabitEthernet1/1/1
        !
        interface TwentyFiveGigE1/1/2
        !
        interface FortyGigabitEthernet1/1/1
        !
      `),
    );

    expect(Object.keys(switchRule(result).port_config)).toEqual(['fe-0/0/0', 'ge-0/0/1', 'ge-0/0/0', 'ge-1/0/47', 'mge-0/1/0', 'et-0/1/1', 'et-0/1/0']);
  });

  it('does not turn VLAN interfaces into ports', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
        !
        interface Vlan1
         no ip address
        !
        interface Vlan10
         ip address 10.1.10.1 255.255.255.0
        !
      `),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/0']);
  });

  it('the management port GigabitEthernet0/0 is not turned into port "ge-0/0/-1" (A7)', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet0/0
         vrf forwarding Mgmt-vrf
         no ip address
        !
        interface GigabitEthernet1/0/1
        !
      `),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/0']);
  });

  it('multigigabit and 100G port names are translated (A7)', async () => {
    const result = await convert(
      ios(`
        interface TwoGigabitEthernet1/0/1
        !
        interface FiveGigabitEthernet1/0/37
        !
        interface HundredGigE1/1/1
        !
      `),
    );

    expect(configuredPorts(result)).toEqual(['et-0/1/0', 'mge-0/0/0', 'mge-0/0/36']);
  });

  it('loopback interfaces are not turned into switch ports (A12)', async () => {
    const result = await convert(
      ios(`
        interface Loopback0
         ip address 10.255.0.1 255.255.255.255
        !
        interface GigabitEthernet1/0/1
        !
      `),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/0']);
  });

  it('interfaces that are not separated by "!" are converted one by one (A9)', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         description Printer
         switchport access vlan 30
         switchport mode access
        interface GigabitEthernet1/0/2
         description Uplink
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/0', 'ge-0/0/1']);
    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'access', port_network: 'printers' });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ mode: 'trunk', all_networks: true });
  });

  it('leaves the application port AppGigabitEthernet1/0/1 out: it does not take the place of GigabitEthernet1/0/1 (A17)', async () => {
    // Catalyst 9000 switches list this internal port after the front panel ports.
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         description Printer
         switchport access vlan 30
         switchport mode access
        !
        interface AppGigabitEthernet1/0/1
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/0']);
    expect(usageOfPort(result, 'ge-0/0/0')).toMatchObject({ port_network: 'printers' });
    expect(result.ports.map((port) => port.source)).toEqual(['GigabitEthernet1/0/1']);
    expect(Object.keys(result.template.port_usages)).toHaveLength(1);
    expect(logsOf(result, 'info').join('\n')).toContain('AppGigabitEthernet1/0/1: internal application port, not converted');
  });
});

/**
 * Some files are not the output of "show running-config" but the commands that were
 * typed or pasted in configuration mode: "interface range", the same interface
 * configured twice, blocks closed by "exit", abbreviated commands.
 */
describe('Cisco IOS: configuration scripts', () => {
  it('"interface range" configures every port of the range (A18)', async () => {
    const result = await convert(
      ios(
        `
        interface range GigabitEthernet1/0/5 - 8
         switchport access vlan 10
         switchport mode access
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/4', 'ge-0/0/5', 'ge-0/0/6', 'ge-0/0/7']);
  });

  it('an interface configured in two blocks keeps the settings of both blocks (A19)', async () => {
    const result = await convert(
      ios(
        `
        interface GigabitEthernet1/0/1
         description Printer
         switchport access vlan 30
         switchport mode access
        !
        interface GigabitEthernet1/0/2
         switchport mode trunk
        !
        interface GigabitEthernet1/0/1
         power inline never
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(result.ports.filter((port) => port.source === 'GigabitEthernet1/0/1')).toHaveLength(1);
    expect(usageOfPort(result, 'ge-0/0/0')).toMatchObject({ port_network: 'printers', poe_disabled: true });
  });

  it('reads abbreviated commands ("int gi1/0/1", "sw acc vl 10", "shut")', async () => {
    const result = await convert(
      ios(
        `
        int gi1/0/1
         desc User port
         sw acc vl 10
         sw mo acc
         shut
        !
        int te1/1/1
         switchp mode trunk
         switchp trunk allowed vlan 10,20
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(result.ports.map((port) => port.source)).toEqual(['GigabitEthernet1/0/1', 'TenGigabitEthernet1/1/1']);
    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'access', port_network: 'users', disabled: true });
    expect(usageFor(result, 'TenGigabitEthernet1/1/1')).toMatchObject({ mode: 'trunk', networks: ['users', 'voice'] });
    expect(portConfig(result, 'ge-0/0/0')).toMatchObject({ description: 'User port' });
    expect(logsOf(result, 'warning', 'error')).toEqual([]);
  });

  it('recognises a script that has no "!" line as a Cisco configuration', async () => {
    const script = ['hostname sw9', 'vlan 10', ' name USERS', 'interface GigabitEthernet1/0/1', ' switchport access vlan 10', ' switchport mode access', ''].join('\n');
    const result = await convert({ name: 'script.txt', text: script });

    expect(result.files[0]).toMatchObject({ format: 'Cisco', success_config: true, success_vlan: true });
    expect(switchRule(result).name).toBe('sw9');
    expect(usageFor(result, 'GigabitEthernet1/0/1').port_network).toBe('users');
  });
});

describe('Cisco IOS: link aggregation', () => {
  it('configures the members of a port-channel as one aggregated entry with the usage of the port-channel', async () => {
    const result = await convert(
      ios(
        `
        interface Port-channel1
         description Uplink to core
         switchport trunk allowed vlan 10,20
         switchport mode trunk
        !
        interface GigabitEthernet1/0/1
         switchport access vlan 10
        !
        interface TenGigabitEthernet1/1/1
         switchport trunk allowed vlan 10,20
         switchport mode trunk
         channel-group 1 mode active
        !
        interface TenGigabitEthernet1/1/2
         switchport trunk allowed vlan 10,20
         switchport mode trunk
         channel-group 1 mode active
        !
        `,
        { vlans: VLANS },
      ),
    );

    expect(Object.keys(switchRule(result).port_config)).toEqual(['mge-0/1/0,mge-0/1/1', 'ge-0/0/0']);
    expect(portConfig(result, 'mge-0/1/0')).toEqual({
      key: 'mge-0/1/0,mge-0/1/1',
      aggregated: true,
      ae_idx: 0,
      description: 'Uplink to core',
      usage: 'uplink_to_core',
    });
    expect(usageFor(result, 'Port-channel1')).toMatchObject({ mode: 'trunk', networks: ['users', 'voice'] });
  });

  it('numbers the aggregated interface from the port-channel number minus one', async () => {
    const result = await convert(
      ios(`
        interface Port-channel12
         switchport mode trunk
        !
        interface TenGigabitEthernet1/1/1
         switchport mode trunk
         channel-group 12 mode active
        !
      `),
    );

    expect(portConfig(result, 'mge-0/1/0')).toMatchObject({ aggregated: true, ae_idx: 11 });
  });
});

describe('Cisco IOS: system settings', () => {
  it('converts DNS servers, DNS suffix and NTP servers', async () => {
    const result = await convert(
      ios(`
        ip name-server 10.0.0.53
        ip name-server 10.0.1.53
        ip domain name corp.example.com
        ntp server 10.0.0.123
        ntp server 10.0.1.123 prefer
      `),
    );

    expect(result.template.dns_servers).toEqual(['10.0.0.53', '10.0.1.53']);
    expect(result.template.dns_suffix).toEqual(['corp.example.com']);
    expect(result.template.ntp_servers).toEqual(['10.0.0.123', '10.0.1.123']);
  });

  it('reads every address of "ip name-server" when several are on one line (A5)', async () => {
    const result = await convert(ios('ip name-server 10.0.0.53 10.0.1.53'));

    expect(result.template.dns_servers).toEqual(['10.0.0.53', '10.0.1.53']);
  });

  it('reads the address of a DNS or NTP server reached through a VRF (A6)', async () => {
    const result = await convert(
      ios(`
        ip name-server vrf Mgmt-vrf 10.0.0.53
        ntp server vrf Mgmt-vrf 10.0.0.123
      `),
    );

    expect(result.template.dns_servers).toEqual(['10.0.0.53']);
    expect(result.template.ntp_servers).toEqual(['10.0.0.123']);
  });

  it('converts syslog servers with their transport and port', async () => {
    const result = await convert(
      ios(`
        logging host 10.0.0.60
        logging host 10.0.0.61 transport tcp port 1514
      `),
    );

    expect(result.template.remote_syslog).toMatchObject({ enabled: true });
    expect(result.template.remote_syslog.servers).toMatchObject([
      { host: '10.0.0.60', protocol: 'udp' },
      { host: '10.0.0.61', protocol: 'tcp' },
    ]);
    expect(endpoints(result.template.remote_syslog.servers)).toEqual(['10.0.0.60:514', '10.0.0.61:1514']);
  });

  it('converts a RADIUS server and never copies its key', async () => {
    const result = await convert(
      ios(`
        radius server ISE1
         address ipv4 10.0.0.80 auth-port 1812 acct-port 1813
         key 7 REDACTED
        !
      `),
    );

    expect(endpoints(result.template.radius_config.auth_servers)).toContain('10.0.0.80:1812');
    expect(result.template.radius_config.auth_servers[0]).toMatchObject({ host: '10.0.0.80', secret: 'to_be_replaced' });
  });

  it('keeps a RADIUS server that uses the default ports (A13)', async () => {
    const result = await convert(
      ios(`
        radius server ISE1
         address ipv4 10.0.0.80
         key 7 REDACTED
        !
      `),
    );

    expect(endpoints(result.template.radius_config.auth_servers)).toEqual(['10.0.0.80:1812']);
  });

  it('converts a TACACS+ server for authentication and accounting', async () => {
    const result = await convert(
      ios(`
        tacacs server TAC1
         address ipv4 10.0.0.70
         key 7 REDACTED
        !
        tacacs server TAC2
         address ipv4 10.0.0.71 port 4949
        !
      `),
    );

    const tacacs = result.template.switch_mgmt.tacacs;
    expect(tacacs.enabled).toBe(true);
    expect(endpoints(tacacs.tacplus_servers)).toEqual(['10.0.0.70:49', '10.0.0.71:4949']);
    expect(endpoints(tacacs.acct_servers)).toEqual(['10.0.0.70:49', '10.0.0.71:4949']);
    expect(tacacs.tacplus_servers[0]).toMatchObject({ secret: 'to_be_replaced' });
  });

  it('enables DHCP snooping on the listed VLANs that are known', async () => {
    const result = await convert(ios('ip dhcp snooping\nip dhcp snooping vlan 10,20,30-31', { vlans: VLANS }));

    expect(result.template.dhcp_snooping).toEqual({ enabled: true, networks: ['users', 'voice', 'printers'] });
  });

  it('does not enable DHCP snooping when the file lists VLANs and does not turn it on, and says so', async () => {
    const result = await convert(
      ios(
        `
        ip dhcp snooping vlan 10,20
        !
        interface GigabitEthernet1/0/1
         switchport mode trunk
        !
        `,
        { vlans: VLANS },
      ),
    );

    // On the switch, the list of VLANs does nothing without "ip dhcp snooping". Turning it on in the
    // template would refuse the DHCP servers that the switch accepts today.
    expect(result.template.dhcp_snooping).toEqual({ enabled: false, networks: [] });
    expect(usageFor(result, 'GigabitEthernet1/0/1')).not.toHaveProperty('allow_dhcpd');
    expect(logsOf(result, 'warning')).toEqual(['DHCP snooping: the file lists VLANs ("ip dhcp snooping vlan") and does not turn DHCP snooping on ("ip dhcp snooping"), so the switch does not do it: not converted']);
  });

  it('applies "no ip dhcp snooping" of a script', async () => {
    const result = await convert(ios('ip dhcp snooping\nip dhcp snooping vlan 10\nno ip dhcp snooping', { vlans: VLANS }));

    expect(result.template.dhcp_snooping.enabled).toBe(false);
  });

  it('converts the "banner motd" text (A4)', async () => {
    const result = await convert(
      ios(`
        banner motd ^C
        Authorized access only
        ^C
      `),
    );

    expect(result.template.switch_mgmt.cli_banner).toBe('Authorized access only');
  });

  it('leaves out what the converter does not handle (local users, lines) and hides the SNMP community', async () => {
    const result = await convert(
      ios(`
        username admin privilege 15 secret 9 REDACTED
        snmp-server community REDACTED RO
        snmp-server location Building A
        !
        line vty 0 4
         transport input ssh
      `),
    );

    expect(result.template.additional_config_cmds).toEqual([]);
    expect(JSON.stringify(result.template)).not.toContain('REDACTED');
  });

  it('reads "ip domain-name" (older syntax of "ip domain name")', async () => {
    const result = await convert(ios('ip domain-name example.net'));

    expect(result.template.dns_suffix).toEqual(['example.net']);
  });

  it('reads "logging <address>" (older syntax of "logging host <address>") and no other "logging" command', async () => {
    const result = await convert(
      ios(`
        logging buffered 16384
        logging trap informational
        logging 10.0.0.60
        logging 10.0.0.61
      `),
    );

    expect(endpoints(result.template.remote_syslog.servers)).toEqual(['10.0.0.60:514', '10.0.0.61:514']);
  });

  it('reads "radius-server host" (older syntax), whose ports are 1645 and 1646 unless it gives others', async () => {
    const result = await convert(
      ios(`
        radius-server host 10.0.0.80 auth-port 1812 acct-port 1813 key 7 REDACTED
        radius-server host 10.0.0.81
      `),
    );

    expect(endpoints(result.template.radius_config.auth_servers)).toEqual(['10.0.0.80:1812', '10.0.0.81:1645']);
    expect(endpoints(result.template.radius_config.acct_servers)).toEqual(['10.0.0.80:1813', '10.0.0.81:1646']);
    expect(JSON.stringify(result.template)).not.toContain('REDACTED');
  });

  it('reads "tacacs-server host" (older syntax)', async () => {
    const result = await convert(
      ios(`
        tacacs-server host 10.0.0.70 key 7 REDACTED
        tacacs-server host 10.0.0.71 port 4949
      `),
    );

    expect(result.template.switch_mgmt.tacacs.enabled).toBe(true);
    expect(endpoints(result.template.switch_mgmt.tacacs.tacplus_servers)).toEqual(['10.0.0.70:49', '10.0.0.71:4949']);
    expect(JSON.stringify(result.template)).not.toContain('REDACTED');
  });
});

describe('Cisco IOS: SNMP', () => {
  const withVlans = (body: string): string => ios(body, { vlans: VLANS });

  it('gives a template without SNMP to a file without SNMP', async () => {
    const result = await convert(withVlans('ip domain name example.net'));

    expect(result.template.snmp_config).toBeUndefined();
  });

  it('reads where the switch is and who to call', async () => {
    const result = await convert(
      withVlans(`
        snmp-server location Building A, floor 2
        snmp-server contact noc@example.com
      `),
    );

    expect(result.template.snmp_config).toEqual({ enabled: true, location: 'Building A, floor 2', contact: 'noc@example.com' });
  });

  it('reads the communities of version 2c with their rights and views, and hides the communities', async () => {
    const result = await convert(
      withVlans(`
        snmp-server view SYSTEM system included
        snmp-server view SYSTEM 1.3.6.1.2.1.1.9 excluded
        snmp-server community N3tMon RO
        snmp-server community wr1te view SYSTEM RW
        snmp-server community bare
      `),
    );

    expect(result.template.snmp_config).toEqual({
      enabled: true,
      views: [
        // Junos does not know the names of Cisco for the objects.
        { view_name: 'SYSTEM', oid: '.1.3.6.1.2.1.1', include: true },
        { view_name: 'SYSTEM', oid: '1.3.6.1.2.1.1.9', include: false },
      ],
      v2c_config: [
        { community_name: 'to_be_replaced_1', authorization: 'read-only' },
        { community_name: 'to_be_replaced_2', authorization: 'read-write', view: 'SYSTEM' },
        { community_name: 'to_be_replaced_3', authorization: 'read-only' },
      ],
    });
    expect(logsOf(result, 'info').filter((message) => message.includes('community'))).toHaveLength(3);
    expect(JSON.stringify(result)).not.toMatch(/n3tmon|wr1te|bare/i);
  });

  it('turns the standard access list of a community into a client list', async () => {
    const result = await convert(
      withVlans(`
        access-list 10 permit 10.0.0.0 0.0.0.255
        access-list 10 permit 10.0.1.5
        access-list 10 deny   any log
        ip access-list standard NMS
         10 permit host 10.0.0.70
         20 permit 10.0.2.0 0.0.0.127
        snmp-server community n3tmon RO 10
        snmp-server community wr1te RW NMS
      `),
    );

    expect(result.template.snmp_config).toMatchObject({
      client_list: [
        { client_list_name: 'acl_10', clients: ['10.0.0.0/24', '10.0.1.5/32'] },
        { client_list_name: 'acl_NMS', clients: ['10.0.0.70/32', '10.0.2.0/25'] },
      ],
      v2c_config: [
        { community_name: 'to_be_replaced_1', authorization: 'read-only', client_list_name: 'acl_10' },
        { community_name: 'to_be_replaced_2', authorization: 'read-write', client_list_name: 'acl_NMS' },
      ],
    });
    expect(logsOf(result, 'warning')).toEqual([]);
  });

  it('warns when an access list says what a client list cannot say, or is not in the file', async () => {
    const result = await convert(
      withVlans(`
        access-list 10 deny   10.0.0.9
        access-list 10 permit 10.0.0.0 0.0.0.255
        snmp-server community n3tmon RO 10
        snmp-server community wr1te RW MISSING
      `),
    );

    expect(result.template.snmp_config?.v2c_config).toEqual([
      { community_name: 'to_be_replaced_1', authorization: 'read-only', client_list_name: 'acl_10' },
      { community_name: 'to_be_replaced_2', authorization: 'read-write' },
    ]);
    expect(logsOf(result, 'warning')).toEqual([
      'SNMP: the access list of a community has entries that a client list cannot say ("deny", a mask with holes). Check the client list',
      'SNMP: the access list of a community is not a standard access list of the file. The community has no client list: every station can use it',
    ]);
  });

  it('never copies a community that the file has encrypted', async () => {
    const text = withVlans('snmp-server community 7 0822455D0A16544541 RO');
    const result = await convertWith({ copyClearTextSecrets: true }, text);

    expect(result.template.snmp_config?.v2c_config).toEqual([{ community_name: 'to_be_replaced_1', authorization: 'read-only' }]);
    expect(logsOf(result, 'info')).toContain('SNMP: the community of this line is "to_be_replaced_1" in the template. The file has it encrypted: type it in the template');
    expect(JSON.stringify(result)).not.toContain('0822455D0A16544541');
  });

  it('turns the stations of versions 1 and 2c into trap groups, with the kinds of traps as categories', async () => {
    const result = await convert(
      withVlans(`
        snmp-server enable traps snmp authentication linkdown linkup coldstart warmstart
        snmp-server enable traps config
        snmp-server enable traps envmon fan shutdown supply temperature status
        snmp-server enable traps bgp
        snmp-server enable traps vtp
        snmp-server enable traps mac-notification change move threshold
        snmp-server host 10.0.0.70 version 2c n3tmon
        snmp-server host 10.0.0.71 vrf Mgmt-vrf version 2c n3tmon udp-port 162
        snmp-server host 10.0.0.72 n3tmon
      `),
    );

    const categories = ['authentication', 'link', 'startup', 'configuration', 'chassis', 'routing'];
    expect(result.template.snmp_config?.trap_groups).toEqual([
      { group_name: 'traps_v2', version: 'v2', targets: ['10.0.0.70', '10.0.0.71'], categories },
      { group_name: 'traps_v1', version: 'v1', targets: ['10.0.0.72'], categories },
    ]);
    expect(logsOf(result, 'info')).toContain('SNMP: 2 kinds of traps of "snmp-server enable traps" have no category in Junos and are left out');
    // The community of a station is not kept: Junos sends the name of the trap group.
    expect(JSON.stringify(result)).not.toContain('n3tmon');
  });

  it('sends every category when "snmp-server enable traps" names no kind', async () => {
    const result = await convert(
      withVlans(`
        snmp-server enable traps
        snmp-server host 10.0.0.70 version 2c n3tmon
      `),
    );

    expect(result.template.snmp_config?.trap_groups).toEqual([{ group_name: 'traps_v2', version: 'v2', targets: ['10.0.0.70'], categories: [] }]);
  });

  it('warns about a station of version 2c on another port than 162', async () => {
    const result = await convert(withVlans('snmp-server host 10.0.0.70 version 2c n3tmon udp-port 1162'));

    expect(logsOf(result, 'warning')).toEqual(['SNMP: a trap group has no port, the traps of versions 1 and 2c go to port 162']);
  });

  it('reads the groups of version 3, and says that a running configuration does not show the users', async () => {
    const result = await convert(
      withVlans(`
        snmp-server view SYSTEM system included
        snmp-server group READERS v3 priv read SYSTEM notify SYSTEM
        snmp-server group WRITERS v3 auth write SYSTEM
        snmp-server group OPEN v3 noauth
      `),
    );

    expect(result.template.snmp_config).toEqual({
      enabled: true,
      views: [
        { view_name: 'SYSTEM', oid: '.1.3.6.1.2.1.1', include: true },
        // The view that a Cisco group reads when it names none: everything.
        { view_name: 'v1default', oid: '.1', include: true },
      ],
      v3_config: {
        vacm: {
          access: [
            { group_name: 'READERS', prefix_list: [{ type: 'default_context_prefix', security_model: 'usm', security_level: 'privacy', read_view: 'SYSTEM', notify_view: 'SYSTEM' }] },
            { group_name: 'WRITERS', prefix_list: [{ type: 'default_context_prefix', security_model: 'usm', security_level: 'authentication', read_view: 'v1default', write_view: 'SYSTEM' }] },
            { group_name: 'OPEN', prefix_list: [{ type: 'default_context_prefix', security_model: 'usm', security_level: 'none', read_view: 'v1default' }] },
          ],
        },
      },
    });
    expect(logsOf(result, 'info')).toContain('SNMP version 3: the file has groups and no user. A running configuration does not show the users ("show snmp user" does): add them to the template');
  });

  it('reads the users of version 3 of a configuration script, without their passwords', async () => {
    const result = await convert(
      withVlans(`
        snmp-server group READERS v3 priv
        snmp-server user monitor READERS v3 auth sha authpass123 priv aes 128 privpass123
        snmp-server user reader READERS v3 auth sha-2 256 authpass456
        snmp-server user legacy READERS v3 auth md5 authpass789 priv des privpass789
        snmp-server user anyone READERS v3
      `),
    );

    expect(result.template.snmp_config?.v3_config).toMatchObject({
      usm: [
        {
          engine_type: 'local_engine',
          users: [
            { name: 'monitor', authentication_type: 'authentication-sha', authentication_password: 'to_be_replaced', encryption_type: 'privacy-aes128', encryption_password: 'to_be_replaced' },
            { name: 'reader', authentication_type: 'authentication-sha256', authentication_password: 'to_be_replaced', encryption_type: 'privacy-none' },
            { name: 'legacy', authentication_type: 'authentication-md5', authentication_password: 'to_be_replaced', encryption_type: 'privacy-des', encryption_password: 'to_be_replaced' },
            { name: 'anyone', authentication_type: 'authentication-none', encryption_type: 'privacy-none' },
          ],
        },
      ],
      vacm: {
        security_to_group: {
          security_model: 'usm',
          content: [
            { security_name: 'monitor', group: 'READERS' },
            { security_name: 'reader', group: 'READERS' },
            { security_name: 'legacy', group: 'READERS' },
            { security_name: 'anyone', group: 'READERS' },
          ],
        },
      },
    });
    expect(logsOf(result, 'info')).toContain('SNMP version 3: the passwords of 3 users are "to_be_replaced" in the template: type them there, or turn on "Copy the SNMP secrets that are in clear text" for those that a file has in clear text');
    expect(JSON.stringify(result)).not.toMatch(/authpass|privpass/);
  });

  it('uses AES with 128 bits in place of 192 or 256 bits, with a warning', async () => {
    const result = await convert(
      withVlans(`
        snmp-server group READERS v3 priv
        snmp-server user monitor READERS v3 auth sha authpass123 priv aes 256 privpass123
      `),
    );

    expect(result.template.snmp_config?.v3_config?.usm?.[0].users[0]).toMatchObject({ encryption_type: 'privacy-aes128' });
    expect(logsOf(result, 'warning')).toEqual(['SNMP version 3: the template has AES with 128 bits only, it is used in place of AES with 192 or 256 bits']);
  });

  it('turns the stations of version 3 into targets, with how the notifications are sent to them', async () => {
    const result = await convert(
      withVlans(`
        snmp-server host 10.0.0.71 version 3 priv monitor
        snmp-server host 10.0.0.72 informs version 3 auth monitor udp-port 1162
      `),
    );

    expect(result.template.snmp_config?.v3_config).toEqual({
      notify: [
        { name: 'traps', tag: 'traps', type: 'trap' },
        { name: 'informs', tag: 'informs', type: 'inform' },
      ],
      target_address: [
        { target_address_name: 'target_10.0.0.71', address: '10.0.0.71', port: '162', tag_list: 'traps', target_parameters: 'traps_monitor' },
        { target_address_name: 'target_10.0.0.72', address: '10.0.0.72', port: '1162', tag_list: 'informs', target_parameters: 'informs_monitor' },
      ],
      target_parameters: [
        { name: 'traps_monitor', message_processing_model: 'v3', security_model: 'usm', security_level: 'privacy', security_name: 'monitor' },
        { name: 'informs_monitor', message_processing_model: 'v3', security_model: 'usm', security_level: 'authentication', security_name: 'monitor' },
      ],
    });
  });

  it('reports the SNMP commands that it does not convert, by their first words', async () => {
    const result = await convert(
      withVlans(`
        snmp-server community n3tmon RO
        snmp-server trap-source Vlan10
        snmp-server ifindex persist
        snmp-server group OLD v2c
      `),
    );

    expect(logsOf(result, 'info').filter((message) => message.startsWith('Not converted'))).toEqual(['Not converted: "snmp-server trap-source"', 'Not converted: "snmp-server ifindex"', 'Not converted: "snmp-server group"']);
  });
});

/** The warnings of a conversion, without the one about the VLAN table that these files do not have. */
const warningsOf = (result: Awaited<ReturnType<typeof convert>>): string[] => logsOf(result, 'warning').filter((message) => !message.startsWith('Unable to retrieve the VLAN list'));

describe('Cisco IOS: what the switch does when the file says nothing', () => {
  it('gives a trunk the native VLAN 1 when the trunk allows it', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport mode trunk
        !
        interface GigabitEthernet1/0/2
         switchport mode trunk
         switchport trunk allowed vlan 1,10,20
        !
        interface GigabitEthernet1/0/3
         switchport mode trunk
         switchport trunk allowed vlan 10,20
        !
        interface GigabitEthernet1/0/4
         switchport mode trunk
         switchport trunk native vlan 99
        !
        interface GigabitEthernet1/0/5
         switchport mode trunk
         switchport trunk allowed vlan 1-100
         switchport trunk allowed vlan remove 1
        !
      `),
    );

    // Frames without a tag are in VLAN 1 on a Cisco trunk. A Mist trunk without port_network drops them.
    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ all_networks: true, port_network: 'default' });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ networks: ['default', 'vlan10', 'vlan20'], port_network: 'default' });
    // VLAN 1 is not allowed on the trunk: the switch drops the frames without a tag.
    expect(usageFor(result, 'GigabitEthernet1/0/3')).not.toHaveProperty('port_network');
    expect(usageFor(result, 'GigabitEthernet1/0/4').port_network).toBe('vlan99');
    expect(usageFor(result, 'GigabitEthernet1/0/5')).not.toHaveProperty('port_network');
    expect(vlanIds(result)).toMatchObject({ default: 1 });
    expect(missingNetworks(result)).toEqual([]);
  });

  it('gives no untagged VLAN to the trunks of a switch that tags its native VLAN', async () => {
    const trunks = `
      interface GigabitEthernet1/0/1
       switchport mode trunk
      !
      interface GigabitEthernet1/0/2
       switchport mode trunk
       switchport trunk native vlan 99
       switchport trunk allowed vlan 1,10,99
      !
      interface GigabitEthernet1/0/3
       switchport mode trunk
       switchport trunk native vlan 99
       no switchport trunk native vlan tag
      !
      interface GigabitEthernet1/0/4
       switchport mode trunk
       no switchport trunk native vlan tag
      !
    `;
    const tagged = await convert(ios(`vlan dot1q tag native\n${dedent(trunks)}`));
    const plain = await convert(ios(trunks));

    // "vlan dot1q tag native": the switch sends VLAN 1 with a tag, and drops the frames without one.
    expect(usageFor(tagged, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'trunk', all_networks: true });
    expect(usageFor(tagged, 'GigabitEthernet1/0/1')).not.toHaveProperty('port_network');
    // The native VLAN is one more tagged VLAN of the trunk.
    expect(usageFor(tagged, 'GigabitEthernet1/0/2')).toMatchObject({ mode: 'trunk', networks: ['default', 'vlan10', 'vlan99'] });
    expect(usageFor(tagged, 'GigabitEthernet1/0/2')).not.toHaveProperty('port_network');
    // "no switchport trunk native vlan tag" takes one port out of it.
    expect(usageFor(tagged, 'GigabitEthernet1/0/3').port_network).toBe('vlan99');
    expect(usageFor(tagged, 'GigabitEthernet1/0/4').port_network).toBe('default');
    expect(logsOf(tagged, 'info')).toContain('The switch sends the native VLAN of its trunks with a tag: the trunk has no untagged VLAN in the template on GigabitEthernet1/0/2');
    expect(warningsOf(tagged)).toEqual([]);

    // Without the command of the switch, the trunks keep their native VLAN.
    expect(usageFor(plain, 'GigabitEthernet1/0/1').port_network).toBe('default');
    expect(usageFor(plain, 'GigabitEthernet1/0/2').port_network).toBe('vlan99');
    expect(warningsOf(plain)).toEqual([]);
  });

  it('gives the template the timers of the first RADIUS server before those of the switch', async () => {
    const result = await convert(
      ios(`
        radius server ISE1
         address ipv4 10.0.0.80 auth-port 1812 acct-port 1813
         timeout 8
         retransmit 2
        !
        radius server ISE2
         address ipv4 10.0.0.81 auth-port 1812 acct-port 1813
        !
        radius-server timeout 10
        radius-server retransmit 5
      `),
    );
    const partly = await convert(
      ios(`
        radius server ISE1
         address ipv4 10.0.0.80 auth-port 1812 acct-port 1813
         retransmit 2
        !
        radius-server timeout 10
        radius-server retransmit 5
      `),
    );

    // On the switch, the timers of a server win over "radius-server timeout" and "radius-server retransmit".
    expect(result.template.radius_config).toMatchObject({ auth_servers_retries: 2, auth_servers_timeout: 8 });
    expect(result.template.radius_config.auth_servers.map((server) => server.timeout)).toEqual([8, 10]);
    expect(partly.template.radius_config).toMatchObject({ auth_servers_retries: 2, auth_servers_timeout: 10 });
  });

  it('counts the Ethernet header in the MTU, as Mist does, and leaves the default out', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         mtu 9198
        !
        interface GigabitEthernet1/0/2
         mtu 1500
        !
        interface GigabitEthernet1/0/3
         mtu 9216
        !
        interface GigabitEthernet1/0/4
         mtu 99999999
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').mtu).toBe(9212);
    expect(usageFor(result, 'GigabitEthernet1/0/2')).not.toHaveProperty('mtu');
    expect(usageFor(result, 'GigabitEthernet1/0/3').mtu).toBe(9216);
    expect(usageFor(result, 'GigabitEthernet1/0/4')).not.toHaveProperty('mtu');
    expect(warningsOf(result)).toEqual(['Not converted: "mtu" on GigabitEthernet1/0/4', 'An MTU of 9230 is above what Mist accepts: set to 9216 on GigabitEthernet1/0/3']);
  });

  it('gives the MTU of the switch ("system mtu") to the ports that have none', async () => {
    const result = await convert(
      ios(`
        system mtu 9198
        !
        interface GigabitEthernet1/0/1
         switchport access vlan 10
        !
        interface GigabitEthernet1/0/2
         switchport access vlan 10
         mtu 1500
        !
      `),
    );
    const older = await convert(
      ios(`
        system mtu 1998
        system mtu jumbo 9000
        system mtu routing 1500
        !
        interface FastEthernet0/1
         switchport access vlan 10
        !
        interface GigabitEthernet0/1
         switchport access vlan 10
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').mtu).toBe(9212);
    expect(usageFor(result, 'GigabitEthernet1/0/2')).not.toHaveProperty('mtu');
    expect(logsOf(result, 'info', 'warning').join('\n')).not.toContain('Not converted');
    // The switches that have "jumbo" keep "system mtu" for their FastEthernet ports.
    expect(usageFor(older, 'FastEthernet0/1').mtu).toBe(2012);
    expect(usageFor(older, 'GigabitEthernet0/1').mtu).toBe(9014);
  });

  it('makes a trunk an edge port with "spanning-tree portfast trunk" only', async () => {
    const result = await convert(
      ios(`
        spanning-tree portfast default
        !
        interface GigabitEthernet1/0/1
         switchport mode trunk
         spanning-tree portfast
        !
        interface GigabitEthernet1/0/2
         switchport mode trunk
         spanning-tree portfast edge trunk
        !
        interface GigabitEthernet1/0/3
         switchport mode access
         spanning-tree portfast
        !
        interface GigabitEthernet1/0/4
         switchport mode trunk
        !
      `),
    );

    // Without "trunk", the switch applies PortFast only while the port is an access port.
    expect(usageFor(result, 'GigabitEthernet1/0/1').stp_edge).toBe(false);
    expect(usageFor(result, 'GigabitEthernet1/0/2').stp_edge).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/3').stp_edge).toBe(true);
    expect(usageFor(result, 'GigabitEthernet1/0/4').stp_edge).toBe(false);
  });

  it('asks for a new authentication every hour after "authentication periodic" alone', async () => {
    const port = (number: number, ...settings: string[]): string => [`interface GigabitEthernet1/0/${number}`, ' switchport access vlan 10', ' dot1x pae authenticator', ...settings.map((setting) => ` ${setting}`), '!'].join('\n');
    const result = await convert(
      ios(
        [
          'dot1x system-auth-control',
          port(1, 'authentication periodic'),
          port(2, 'authentication periodic', 'authentication timer reauthenticate server'),
          port(3, 'dot1x reauthentication', 'dot1x timeout reauth-period 7200'),
          port(4, 'authentication timer reauthenticate 600'),
          port(5, 'authentication periodic', 'authentication timer reauthenticate 5'),
        ].join('\n'),
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').reauth_interval).toBe(3600);
    // The RADIUS server gives the interval: nothing to write.
    expect(usageFor(result, 'GigabitEthernet1/0/2')).not.toHaveProperty('reauth_interval');
    expect(usageFor(result, 'GigabitEthernet1/0/3').reauth_interval).toBe(7200);
    // A timer without "authentication periodic" is not used by the switch.
    expect(usageFor(result, 'GigabitEthernet1/0/4')).not.toHaveProperty('reauth_interval');
    expect(usageFor(result, 'GigabitEthernet1/0/5').reauth_interval).toBe(10);
    expect(warningsOf(result)).toEqual(['A re-authentication every 5 seconds is under what Mist accepts: set to 10 on GigabitEthernet1/0/5']);
  });

  it('warns when ports have 802.1X and the switch does not turn it on', async () => {
    const body = `
      interface GigabitEthernet1/0/1
       switchport access vlan 10
       authentication port-control auto
       dot1x pae authenticator
      !
      interface GigabitEthernet1/0/2
       switchport access vlan 10
       authentication port-control auto
       dot1x pae authenticator
      !
    `;
    const off = await convert(ios(body));
    const on = await convert(ios(`dot1x system-auth-control\n${body}`));

    expect(warningsOf(off)).toEqual(['802.1X is configured on 2 ports, and the file does not turn it on for the switch ("dot1x system-auth-control"). The template turns it on for these ports: check that this is what you want']);
    expect(usageFor(off, 'GigabitEthernet1/0/1').port_auth).toBe('dot1x');
    expect(warningsOf(on)).toEqual([]);
  });

  it('reads the timers of the RADIUS servers', async () => {
    const result = await convert(
      ios(`
        radius server ISE1
         address ipv4 10.0.0.80 auth-port 1812 acct-port 1813
        !
        radius server ISE2
         address ipv4 10.0.0.81 auth-port 1812 acct-port 1813
         timeout 20
         retransmit 1
        !
        radius-server timeout 10
        radius-server retransmit 5
        radius-server dead-criteria time 5 tries 3
      `),
    );
    const own = await convert(
      ios(`
        radius server ISE
         address ipv4 10.0.0.80 auth-port 1812 acct-port 1813
         timeout 8
         retransmit 2
      `),
    );
    const none = await convert(ios('radius-server host 10.0.0.80 auth-port 1812 acct-port 1813 key 7 REDACTED'));

    // The timers of the switch, which are written after the servers in a running configuration
    expect(result.template.radius_config).toMatchObject({ auth_servers_retries: 5, auth_servers_timeout: 10 });
    expect(result.template.radius_config.auth_servers.map((server) => server.timeout)).toEqual([10, 20]);
    expect(own.template.radius_config).toMatchObject({ auth_servers_retries: 2, auth_servers_timeout: 8 });
    expect(none.template.radius_config).toMatchObject({ auth_servers_retries: 3, auth_servers_timeout: 5 });
  });

  it('does not take the name that the switch gives to a VLAN without a name for a name', async () => {
    const result = await convert(
      ios(
        `
        vlan 30
         name VLAN0030
        !
        vlan 40
         name VLAN0010
        !
        `,
        { vlans: { 10: 'VLAN0010', 20: 'VOICE' } },
      ),
    );

    // "VLAN0010" is what "show vlan" prints for VLAN 10 when it has no name.
    expect(vlanIds(result)).toEqual({ vlan10: 10, voice: 20, vlan30: 30, vlan0010: 40 });
  });
});

describe('Cisco IOS: values that are not what the switch accepts', () => {
  it('refuses a link aggregation whose number is not one', async () => {
    const result = await convert(
      ios(`
        interface Port-channel0
         switchport mode trunk
        !
        interface GigabitEthernet1/0/1
         switchport access vlan 10
         channel-group abc mode active
        !
        interface GigabitEthernet1/0/2
         switchport access vlan 10
         channel-group 99999 mode active
        !
      `),
    );

    expect(configuredPorts(result)).toEqual(['ge-0/0/0', 'ge-0/0/1']);
    expect(portConfig(result, 'ge-0/0/0')).not.toHaveProperty('aggregated');
    expect(warningsOf(result)).toEqual(['Not converted: "channel-group" on 2 ports, the first is GigabitEthernet1/0/1', 'Port-channel0 has no member port in the file: not converted']);
  });

  it('reads "speed nonegotiate", and reports the forms of "speed" that it does not convert', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         speed nonegotiate
        !
        interface GigabitEthernet1/0/2
         speed auto 10 100
        !
        interface GigabitEthernet1/0/3
         speed 100
         duplex full
        !
        interface GigabitEthernet1/0/4
         speed 100
         duplex full
         no speed
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ speed: 'auto', disable_autoneg: true });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ speed: 'auto', disable_autoneg: false });
    expect(usageFor(result, 'GigabitEthernet1/0/3')).toMatchObject({ speed: '100m', duplex: 'full', disable_autoneg: true });
    expect(usageFor(result, 'GigabitEthernet1/0/4')).toMatchObject({ speed: 'auto', duplex: 'full', disable_autoneg: false });
    expect(warningsOf(result)).toEqual(['Not converted: "speed" on GigabitEthernet1/0/2']);
  });

  it('keeps the default port of a server whose port is not one', async () => {
    const result = await convert(
      ios(`
        radius server ISE
         address ipv4 10.0.0.80 auth-port 99999 acct-port 0
         timeout 99999
        !
        tacacs server TAC
         address ipv4 10.0.0.70
         port 70000
        !
        logging host 10.0.0.60 transport tcp port 70000
        logging host 10.0.0.61 transport xyz port 1514
        logging host 10.0.0.62 transport udp port 1514
      `),
    );

    expect(endpoints(result.template.radius_config.auth_servers)).toEqual(['10.0.0.80:1812']);
    // Port 0 turns accounting off for the server.
    expect(result.template.radius_config.acct_servers).toEqual([]);
    expect(result.template.radius_config.auth_servers_timeout).toBe(5);
    expect(endpoints(result.template.switch_mgmt.tacacs.tacplus_servers)).toEqual(['10.0.0.70:49']);
    expect(endpoints(result.template.remote_syslog.servers)).toEqual(['10.0.0.60:514', '10.0.0.62:1514']);
    expect(logsOf(result, 'info')).toEqual(['Not converted: "radius: timeout"', 'Not converted: "tacacs: port"']);
  });

  it('sets a syslog server over TLS to TCP, with a warning', async () => {
    const result = await convert(ios('logging host 10.0.0.60 transport tls port 6514\nlogging host 10.0.0.61 transport tls'));

    expect(result.template.remote_syslog.servers.map((server) => `${server.protocol} ${server.host}:${server.port}`)).toEqual(['tcp 10.0.0.60:6514', 'tcp 10.0.0.61:6514']);
    expect(warningsOf(result)).toEqual(['Syslog over TLS has no equivalent in a template: 10.0.0.60, 10.0.0.61 are set to TCP. Check that the server accepts it, and its port']);
  });

  it('gives no subnet to an interface whose mask is not one', async () => {
    const result = await convert(
      ios(`
        interface Vlan10
         ip address 10.1.10.1 255.0.255.0
        !
        interface Vlan20
         ip address 10.1.20.1 255.255.255.0
        !
      `),
    );

    expect(result.template.networks).toEqual({ vlan20: { vlan_id: '20', subnet: '10.1.20.0/24' } });
  });

  it('does not turn SNMP on for lines that give nothing to a template', async () => {
    const traps = await convert(ios('snmp-server enable traps snmp linkdown linkup\nsnmp-server enable traps'));
    const ignored = await convert(ios('snmp-server ifindex persist\nsnmp-server packetsize 1400\nsnmp-server zzz 1'));
    const real = await convert(ios('snmp-server location Building A'));

    expect(traps.template).not.toHaveProperty('snmp_config');
    expect(ignored.template).not.toHaveProperty('snmp_config');
    expect(real.template.snmp_config).toEqual({ enabled: true, location: 'Building A' });
  });
});

describe('Cisco IOS: scripts that take settings back', () => {
  it('takes back one setting of storm control with "no", and keeps the others', async () => {
    const port = (name: string, ...settings: string[]): string => [`interface ${name}`, ' switchport access vlan 10', ' switchport mode access', ' storm-control broadcast level 10.00', ' storm-control multicast level 10.00', ' storm-control action shutdown', ...settings.map((setting) => ` ${setting}`), '!'].join('\n');
    const result = await convert(
      ios(
        [
          port('GigabitEthernet1/0/1', 'no storm-control broadcast level'),
          port('GigabitEthernet1/0/2', 'no storm-control action shutdown'),
          port('GigabitEthernet1/0/3', 'no storm-control action trap'),
          port('GigabitEthernet1/0/4', 'no storm-control broadcast level 10.00', 'no storm-control multi level', 'no storm-control action shutdown'),
        ].join('\n'),
      ),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1').storm_control).toEqual({ no_broadcast: true, no_multicast: false, no_registered_multicast: false, no_unknown_unicast: true, percentage: 10, disable_port: true });
    expect(usageFor(result, 'GigabitEthernet1/0/2').storm_control).toEqual({ no_broadcast: false, no_multicast: false, no_registered_multicast: false, no_unknown_unicast: true, percentage: 10 });
    expect(usageFor(result, 'GigabitEthernet1/0/3').storm_control).toEqual({ no_broadcast: false, no_multicast: false, no_registered_multicast: false, no_unknown_unicast: true, percentage: 10, disable_port: true });
    expect(usageFor(result, 'GigabitEthernet1/0/4')).not.toHaveProperty('storm_control');
    expect(warningsOf(result)).toEqual([]);
  });

  it('converts a trunk whose script does not repeat "switchport mode trunk", with a warning', async () => {
    const result = await convert(
      ios(`
        interface GigabitEthernet1/0/1
         switchport trunk allowed vlan 10,20
        !
        interface GigabitEthernet1/0/2
         switchport trunk native vlan 99
         switchport access vlan 10
        !
      `),
    );

    expect(usageFor(result, 'GigabitEthernet1/0/1')).toMatchObject({ mode: 'trunk', networks: ['vlan10', 'vlan20'] });
    // With an access VLAN too, nothing says that the port is a trunk.
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ mode: 'access', port_network: 'vlan10' });
    expect(warningsOf(result)).toEqual(['The port has settings of a trunk ("switchport trunk ...") and no "switchport mode": converted as a trunk on GigabitEthernet1/0/1']);
  });

  it('applies the "no" commands of a script to the settings above them', async () => {
    const result = await convert(
      ios(`
        dot1x system-auth-control
        interface GigabitEthernet1/0/1
         description Old desk
         switchport access vlan 10
         switchport voice vlan 20
         switchport port-security
         switchport port-security mac-address sticky
         spanning-tree portfast
         spanning-tree bpduguard enable
         power inline never
         mtu 9000
         mab
         dot1x pae authenticator
         authentication periodic
         ip dhcp snooping trust
         storm-control broadcast level 10.00
         channel-group 1 mode active
        !
        interface GigabitEthernet1/0/1
         no description
         no switchport voice vlan
         no switchport port-security mac-address sticky
         no switchport port-security
         no spanning-tree portfast
         no spanning-tree bpduguard enable
         no power inline never
         no mtu
         no mab
         no dot1x pae authenticator
         no authentication periodic
         no ip dhcp snooping trust
         no storm-control broadcast level
         no channel-group
        !
        interface GigabitEthernet1/0/2
         switchport mode trunk
         switchport trunk native vlan 99
         switchport trunk allowed vlan 10,20
         no switchport trunk native vlan
         no switchport trunk allowed vlan
        !
        interface GigabitEthernet1/0/3
         switchport mode trunk
         switchport access vlan 30
         no switchport mode
         no switchport access vlan
        !
      `),
    );

    const desk = usageFor(result, 'GigabitEthernet1/0/1');
    expect(desk).toMatchObject({ mode: 'access', port_network: 'vlan10', mac_limit: 0, persist_mac: false, stp_edge: false, poe_disabled: false, enable_mac_auth: false });
    for (const setting of ['voip_network', 'mtu', 'port_auth', 'reauth_interval', 'allow_dhcpd', 'storm_control']) expect(desk).not.toHaveProperty(setting);
    expect(portConfig(result, 'ge-0/0/0')).toEqual({ key: 'ge-0/0/0', usage: 'access_vlan10' });
    expect(usageFor(result, 'GigabitEthernet1/0/2')).toMatchObject({ mode: 'trunk', all_networks: true, port_network: 'default' });
    expect(usageFor(result, 'GigabitEthernet1/0/3')).toMatchObject({ mode: 'access', port_network: 'default' });
    expect(warningsOf(result)).toEqual([]);
  });
});
