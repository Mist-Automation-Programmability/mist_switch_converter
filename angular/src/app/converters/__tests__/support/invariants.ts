/**
 * Invariants: rules that every exported template must respect, whatever the input.
 * A check returns one line per violation; an empty list means the rule holds.
 *
 * They are checked on every fixture (`invariants.test.ts`) and counted on the local
 * configurations of `test_configs` (`local-configs.test.ts`).
 */
import { Conversion, endpoints, missingNetworks, PortUsage } from './harness';

export type Check = (result: Conversion) => string[];

// Two rules below are assumptions to confirm against the Mist API:
//  - names of networks and port usages accept letters, digits, "_" and "-", and are
//    32 characters long at most,
//  - a port usage in access mode needs a network (port_network).
// The ranges of numbers, the protocols of syslog and the names of switch rules are those of
// the OpenAPI definition of the Mist API (github.com/tmunzer/mist_openapi).
const MIST_NAME = /^[A-Za-z0-9_-]{1,32}$/;
const JUNOS_PORT = /^(ge|mge|xe|et|fe)-\d+\/\d+\/\d+$/;
const SPEEDS = ['auto', '10m', '100m', '1g', '2.5g', '5g', '10g', '25g', '40g', '100g'];
const DUPLEXES = ['auto', 'half', 'full'];

const usages = (result: Conversion): Array<[string, PortUsage]> => Object.entries(result.template.port_usages);

function duplicates(values: string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

// Rules that are also named in KNOWN_VIOLATIONS of invariants.test.ts.
export const NETWORKS_EXIST = 'every network that a port usage or DHCP snooping refers to exists';
export const PORT_NAMES_ARE_VALID = 'ports of switch rules have Junos port names';
export const VLAN_IDS_ARE_VALID = 'VLAN ids are whole numbers between 1 and 4094';
export const NAMES_ARE_VALID = 'names of networks and port usages only use letters, digits, "_" and "-" (32 characters at most)';
export const MODE_IS_KNOWN = 'port usages are in access or trunk mode';
export const ACCESS_HAS_NETWORK = 'port usages in access mode have a network';
export const SERVERS_ARE_COMPLETE = 'servers have a host and a port, and are listed once';
export const VALUES_ARE_IN_RANGE = 'numbers are within the ranges of the Mist API (MTU, MAC limit, re-authentication, storm control, RADIUS timers, link aggregations)';
export const RULES_ARE_ACCEPTED = 'switch rules have a name that Mist accepts, and no rule hides a rule that comes after it';
// On fixtures this rule looks for the placeholder REDACTED. Local configurations have real
// secrets, so local-configs.test.ts replaces it by a search for the secrets of the sources.
export const SECRETS_ARE_NOT_COPIED = 'secrets of the source files are never copied';

export const INVARIANTS: Record<string, Check> = {
  [NETWORKS_EXIST]: (result) => missingNetworks(result),

  'every port of a switch rule uses an existing port usage': (result) =>
    result.template.switch_matching.rules.flatMap((rule) =>
      Object.entries(rule.port_config)
        .filter(([, port]) => !(port.usage in result.template.port_usages))
        .map(([key, port]) => `${rule.name} ${key}: ${port.usage}`),
    ),

  [PORT_NAMES_ARE_VALID]: (result) =>
    result.template.switch_matching.rules.flatMap((rule) =>
      Object.keys(rule.port_config)
        .flatMap((key) => key.split(','))
        .filter((port) => !JUNOS_PORT.test(port))
        .map((port) => `${rule.name} ${port}`),
    ),

  'a port is configured once per switch rule': (result) =>
    result.template.switch_matching.rules.flatMap((rule) =>
      duplicates(Object.keys(rule.port_config).flatMap((key) => key.split(','))).map((port) => `${rule.name} ${port}`),
    ),

  'switch rules have a name, and no two rules have the same name': (result) => {
    const names = result.template.switch_matching.rules.map((rule) => rule.name);
    return [...names.filter((name) => !name).map(() => '(empty name)'), ...duplicates(names)];
  },

  [VLAN_IDS_ARE_VALID]: (result) =>
    Object.entries(result.template.networks)
      .filter(([, network]) => !/^\d+$/.test(String(network.vlan_id)) || Number(network.vlan_id) < 1 || Number(network.vlan_id) > 4094)
      .map(([name, network]) => `${name}: ${network.vlan_id}`),

  'a VLAN id belongs to one network only': (result) => duplicates(Object.values(result.template.networks).map((network) => String(network.vlan_id))),

  [NAMES_ARE_VALID]: (result) =>
    [...Object.keys(result.template.networks), ...Object.keys(result.template.port_usages)].filter((name) => !MIST_NAME.test(name)),

  [MODE_IS_KNOWN]: (result) =>
    usages(result)
      .filter(([, usage]) => usage.mode !== 'access' && usage.mode !== 'trunk')
      .map(([name, usage]) => `${name}: ${usage.mode}`),

  [ACCESS_HAS_NETWORK]: (result) =>
    usages(result)
      .filter(([, usage]) => usage.mode === 'access' && !usage.port_network)
      .map(([name]) => name),

  'speed and duplex have values that Mist knows': (result) =>
    usages(result)
      .filter(([, usage]) => !SPEEDS.includes(String(usage.speed)) || !DUPLEXES.includes(String(usage.duplex)))
      .map(([name, usage]) => `${name}: speed ${usage.speed}, duplex ${usage.duplex}`),

  [SERVERS_ARE_COMPLETE]: (result) => {
    const lists: Record<string, Array<{ host: string; port: string }>> = {
      'radius auth': result.template.radius_config.auth_servers,
      'radius acct': result.template.radius_config.acct_servers,
      tacacs: result.template.switch_mgmt.tacacs.tacplus_servers,
      'tacacs acct': result.template.switch_mgmt.tacacs.acct_servers,
      syslog: result.template.remote_syslog.servers,
    };
    return Object.entries(lists).flatMap(([list, servers]) => {
      const all = endpoints(servers);
      const incomplete = all.filter((endpoint) => !/^[^:]+:\d+$/.test(endpoint));
      return [...incomplete, ...duplicates(all)].map((endpoint) => `${list} ${endpoint}`);
    });
  },

  'ports of servers are between 1 and 65535, and syslog uses TCP or UDP': (result) => {
    const servers: Array<{ host: string; port: string | number }> = [
      ...result.template.radius_config.auth_servers,
      ...result.template.radius_config.acct_servers,
      ...result.template.switch_mgmt.tacacs.tacplus_servers,
      ...result.template.switch_mgmt.tacacs.acct_servers,
      ...result.template.remote_syslog.servers,
      { host: 'RADIUS change of authorization', port: result.template.radius_config.coa_port },
    ];
    return [
      ...servers.filter((server) => !/^\d+$/.test(String(server.port)) || Number(server.port) < 1 || Number(server.port) > 65535).map((server) => `${server.host}:${server.port}`),
      ...result.template.remote_syslog.servers.filter((server) => server.protocol !== 'tcp' && server.protocol !== 'udp').map((server) => `${server.host} ${server.protocol}`),
    ];
  },

  [VALUES_ARE_IN_RANGE]: (result) => {
    const between = (value: unknown, min: number, max: number): boolean => value === undefined || (Number.isInteger(value) && (value as number) >= min && (value as number) <= max);
    const radius = result.template.radius_config;
    return [
      ...usages(result).flatMap(([name, usage]) => [
        ...(between(usage.mtu, 256, 9216) ? [] : [`${name}: mtu ${usage.mtu}`]),
        ...(between(usage.mac_limit, 0, 16383) ? [] : [`${name}: mac_limit ${usage.mac_limit}`]),
        ...(between(usage.reauth_interval, 10, 65535) ? [] : [`${name}: reauth_interval ${usage.reauth_interval}`]),
        ...(between(usage.storm_control?.percentage, 0, 100) ? [] : [`${name}: storm control ${usage.storm_control?.percentage}`]),
      ]),
      ...(between(radius.auth_servers_retries, 1, 100) ? [] : [`RADIUS retries ${radius.auth_servers_retries}`]),
      ...(between(radius.auth_servers_timeout, 1, 1000) ? [] : [`RADIUS timeout ${radius.auth_servers_timeout}`]),
      ...result.template.switch_matching.rules.flatMap((rule) =>
        Object.entries(rule.port_config)
          .filter(([, port]) => port.aggregated && !between(port.ae_idx, 0, 4095))
          .map(([key, port]) => `${rule.name} ${key}: ae_idx ${port.ae_idx}`),
      ),
    ];
  },

  [RULES_ARE_ACCEPTED]: (result) => {
    const rules = result.template.switch_matching.rules.map((rule) => ({ name: rule.name, start: String(Object.entries(rule).find(([key]) => key.startsWith('match_name['))?.[1] ?? '') }));
    return [
      ...rules.filter((rule) => rule.name.length > 32 || rule.name === 'default').map((rule) => `name "${rule.name}"`),
      // Mist applies the first rule that matches the start of the name of a switch.
      ...rules.flatMap((rule, index) => rules.slice(index + 1).filter((later) => later.start !== rule.start && later.start.startsWith(rule.start)).map((later) => `"${rule.name}" comes before "${later.name}" and hides it`)),
    ];
  },

  'a RADIUS server is not listed with two different ports for authentication': (result) =>
    duplicates(result.template.radius_config.auth_servers.map((server) => server.host)),

  [SECRETS_ARE_NOT_COPIED]: (result) =>
    // Every secret in the fixtures is the word REDACTED, so finding it in the output means a secret was copied.
    [JSON.stringify(result.template), JSON.stringify(result.logs)].filter((text) => text.includes('REDACTED')).map(() => 'REDACTED found in the output'),

  'the converter raises no exception': (result) => result.errors.map((error) => String(error)),
};
