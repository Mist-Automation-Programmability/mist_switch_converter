import { describe, expect, it } from 'vitest';
import { detectFormat } from '../../detect';

const text = (...lines: string[]): string => lines.join('\n');

describe('Detection of the type of file', () => {
  it('recognises a Cisco IOS running configuration', () => {
    expect(detectFormat(text('Building configuration...', '!', 'version 17.9', 'hostname sw1', '!', 'interface GigabitEthernet1/0/1', ' switchport mode access', '!', 'end'))).toEqual({ vendor: 'cisco-ios' });
  });

  it('recognises a Cisco IOS script without any "!" line, with abbreviated commands', () => {
    expect(detectFormat(text('conf t', 'int gi1/0/1', 'sw mode access', 'shut', 'exit'))).toEqual({ vendor: 'cisco-ios' });
  });

  it('recognises a Cisco IOS capture with Windows line endings', () => {
    expect(detectFormat('sw1#show running-config\r\nhostname sw1\r\ninterface GigabitEthernet1/0/1\r\n shutdown\r\n')).toEqual({ vendor: 'cisco-ios' });
  });

  it('recognises the commands of a Cisco IOS terminal after their prompts', () => {
    expect(detectFormat(text('sw1#configure terminal', 'sw1(config)#interface GigabitEthernet1/0/1', 'sw1(config-if)#description Printer', 'sw1(config-if)#end'))).toEqual({ vendor: 'cisco-ios' });
    expect(detectFormat(text('sw1>enable', 'sw1#sh run', 'Building configuration...'))).toEqual({ vendor: 'cisco-ios' });
  });

  it('recognises Junos "display set" output', () => {
    expect(detectFormat(text('admin@ex1> show configuration | display set', 'set version 21.4R3', 'set system host-name ex1', 'set vlans USERS vlan-id 10'))).toEqual({ vendor: 'junos' });
  });

  it('does not take a Cisco configuration with a route-map for Junos', () => {
    expect(detectFormat(text('hostname sw1', '!', 'route-map PBR permit 10', ' set ip next-hop 10.0.0.1', ' set interface Null0', '!', 'interface GigabitEthernet1/0/1'))).toEqual({ vendor: 'cisco-ios' });
  });

  it('refuses a Junos configuration with braces and says how to save it', () => {
    const detection = detectFormat(text('system {', '    host-name ex1;', '}', 'vlans {', '    USERS {', '        vlan-id 10;', '    }', '}'));

    expect(detection.vendor).toBeUndefined();
    expect(detection.reason).toContain('display set');
  });

  it('recognises an Aruba AOS-CX configuration, which looks like Cisco IOS', () => {
    expect(detectFormat(text('!', '!Version ArubaOS-CX FL.10.10.1020', 'hostname cx1', 'vlan 10', 'interface 1/1/1', '    no shutdown', '    no routing', '    vlan access 10'))).toEqual({ vendor: 'aruba-cx' });
    // The header of the releases that are named AOS-CX, on a switch that has nothing but its header.
    expect(detectFormat(text('Current configuration:', '!', '!Version AOS-CX PL.10.06.0001', '!export-password: default', 'ntp enable'))).toEqual({ vendor: 'aruba-cx' });
    // Without its header line, too.
    expect(detectFormat(text('hostname cx1', 'interface 1/1/1', '    no routing', '    vlan access 10'))).toEqual({ vendor: 'aruba-cx' });
    expect(detectFormat('hostname cx1\r\ninterface 1/1/1\r\n    vlan trunk native 1\r\n')).toEqual({ vendor: 'aruba-cx' });
  });

  it('does not take a Cisco configuration for an Aruba one', () => {
    // A Cisco port is never named by its numbers alone.
    expect(detectFormat(text('hostname sw1', 'interface GigabitEthernet1/0/1', ' switchport mode access', 'interface Vlan10', ' no routing'))).toEqual({ vendor: 'cisco-ios' });
  });

  it('refuses a Cisco NX-OS configuration', () => {
    const detection = detectFormat(text('!Command: show running-config', 'version 9.3(8)', 'hostname nx1', 'feature lacp', 'feature interface-vlan', 'interface Ethernet1/1', '  switchport mode trunk'));

    expect(detection.vendor).toBeUndefined();
    expect(detection.reason).toContain('NX-OS');
  });

  it('recognises Junos commands that were typed in configuration mode, after their prompts', () => {
    expect(detectFormat(text('[edit]', 'admin@ex1# set system host-name ex1', '[edit]', 'admin@ex1# set vlans USERS vlan-id 10', '{master:0}[edit]', 'admin@ex1# set interfaces ge-0/0/0 unit 0 family ethernet-switching'))).toEqual({ vendor: 'junos' });
  });

  it.each([
    ['Cisco IOS-XR', ['!! IOS XR Configuration 7.5.2', 'hostname xr1', 'interface GigabitEthernet0/0/0/0', ' shutdown']],
    ['Cisco ASA', ['ASA Version 9.16(4)', '!', 'hostname fw1', 'interface GigabitEthernet0/0', ' nameif outside']],
    ['Arista EOS', ['! Command: show running-config', '! device: sw1 (DCS-7050SX3-48YC8, EOS-4.28.3M)', '!', 'hostname sw1', 'interface Ethernet1', '   switchport mode trunk']],
    ['ArubaOS-Switch', ['; J9729A Configuration Editor; Created on release #WB.16.10.0016', 'hostname "sw1"', 'vlan 10', '   name "USERS"', '   untagged 1-24', '   exit']],
    ['ArubaOS-Switch', ['hostname "sw1"', 'interface 1', '   name "Printer"', '   exit', 'vlan 10', '   untagged 1-24', '   tagged 25-26', '   exit']],
    ['HPE Comware', ['#', ' version 7.1.070, Release 3208P03', '#', ' sysname sw1', '#', 'interface GigabitEthernet1/0/1', ' port link-mode bridge', ' port access vlan 10']],
    ['HPE Comware', ['interface GigabitEthernet1/0/1', ' port link-type trunk', ' port trunk permit vlan 10 20']],
    ['Fortinet', ['#config-version=FS124E-7.02-FW-build0419', 'config system global', '    set hostname "sw1"', 'end']],
    ['Fortinet', ['config system interface', '    edit "mgmt"', '        set snmp-index 1', '    next', 'end', 'config switch interface', '    edit "port1"', '        set native-vlan 10', '    next', 'end']],
  ])('refuses a %s configuration and names the system', (system, lines) => {
    const detection = detectFormat(text(...lines));

    expect(detection.vendor).toBeUndefined();
    expect(detection.reason).toContain(`This is a ${system}`);
    expect(detection.reason).toContain('are supported');
  });

  it('refuses a Junos configuration in XML or in JSON and says how to save it', () => {
    const xml = detectFormat(text('<rpc-reply xmlns:junos="http://xml.juniper.net/junos/21.4R3/junos">', '    <configuration>', '        <system>', '            <host-name>ex1</host-name>', '        </system>', '    </configuration>', '</rpc-reply>'));
    const json = detectFormat(text('{', '    "configuration" : {', '        "system" : {', '            "host-name" : "ex1"', '        }', '    }', '}'));

    expect(xml).toEqual({ reason: expect.stringContaining('in XML') });
    expect(xml.reason).toContain('display set');
    expect(json).toEqual({ reason: expect.stringContaining('in JSON') });
  });

  it('does not take the "set" lines of another system for Junos', () => {
    expect(detectFormat(text('edit "port1"', 'set snmp-index 1', 'set security-mode none', 'set system-id 4')).vendor).toBeUndefined();
  });

  it('does not know a file that is not a configuration', () => {
    expect(detectFormat('Switch inventory\nsw1 10.0.0.1\nsw2 10.0.0.2\n')).toEqual({});
    expect(detectFormat('')).toEqual({});
  });
});
