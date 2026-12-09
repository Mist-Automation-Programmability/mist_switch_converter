import { describe, expect, it } from 'vitest';
import { commandGroups, filterGroups, PLATFORMS } from './platforms';

describe('platforms', () => {
  it('has the commands of every platform, the top level first', () => {
    for (const platform of PLATFORMS) {
      const groups = commandGroups(platform.name);
      expect(groups.length).toBeGreaterThan(1);
      expect(groups[0].title).toBe('At the top level');
      expect(groups[0].block).toBeUndefined();
      expect(groups.every((group) => group.commands.length > 0)).toBe(true);
    }
  });

  it('names the block of the commands written inside one', () => {
    const groups = commandGroups('Cisco IOS and IOS-XE');
    expect(groups.find((group) => group.block === 'interface')?.commands).toContain('switchport access vlan <id>');
  });

  it('filters the commands, or keeps a whole block whose name matches', () => {
    const groups = commandGroups('Cisco IOS and IOS-XE');
    const voice = filterGroups(groups, 'VOICE vlan');
    expect(voice.flatMap((group) => group.commands)).toEqual(['switchport voice vlan <id>', 'no switchport voice vlan ...']);
    const radius = filterGroups(groups, 'radius server');
    expect(radius.find((group) => group.block === 'radius server')?.commands).toEqual(groups.find((group) => group.block === 'radius server')?.commands);
    expect(filterGroups(groups, '  ')).toBe(groups);
  });
});
