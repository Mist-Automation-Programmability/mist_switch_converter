import { expect, it, vi } from 'vitest';
import { convert } from '../../convert';

// A template builder that fails, as a bug of the converter would make it fail.
vi.mock('../../template/build', () => ({
  buildTemplate: () => {
    throw new Error('something unexpected');
  },
}));

it('gives an empty template and says why when the template cannot be built', () => {
  const result = convert([{ name: 'sw1.txt', text: 'hostname sw1\n!\ninterface GigabitEthernet1/0/1\n switchport access vlan 10\n!\n' }]);

  expect(result.files[0]).toMatchObject({ name: 'sw1.txt', format: 'Cisco', converted: false, message: 'Error when building the template' });
  expect(result.diagnostics.filter((entry) => entry.severity === 'error')).toEqual([
    { severity: 'error', code: 'internal-error', message: 'Error when building the template: something unexpected', file: '' },
  ]);
  expect(result.template.switch_matching).toEqual({ enabled: false, rules: [] });
  expect(result.template.port_usages).toEqual({});
  expect(result.ports).toEqual([]);
});
