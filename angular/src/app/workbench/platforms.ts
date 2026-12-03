/**
 * The platforms that the converter reads, and how to save a configuration on each.
 * Shown on the start page and in the Supported platforms panel.
 */
import { supportedCommands } from '../converters/supported';

export interface Platform {
  /** Class of its vendor square. */
  vendor: 'cisco' | 'juniper' | 'aruba';
  /** Name, as `supportedCommands()` gives it. */
  name: string;
  /** The commands to type on the switch, in order, to save what the converter reads. */
  save: string[];
  /** One line on the file to save. */
  note: string;
}

export const PLATFORMS: ReadonlyArray<Platform> = [
  {
    vendor: 'cisco',
    name: 'Cisco IOS and IOS-XE',
    save: ['terminal length 0', 'show vlan brief', 'show running-config'],
    note: 'Both outputs in one file. Without the VLAN list, networks are named after their ids.',
  },
  {
    vendor: 'juniper',
    name: 'Juniper Junos',
    save: ['set cli screen-length 0', 'show configuration | display inheritance | display set'],
    note: 'Interface ranges name the port profiles.',
  },
  {
    vendor: 'aruba',
    name: 'Aruba AOS-CX',
    save: ['show running-config'],
    note: 'Keep the indentation of the blocks.',
  },
];

/** A group of commands written at the same place of a configuration. */
export interface CommandGroup {
  /** "At the top level", "Inside interface". */
  title: string;
  /** The block the commands are written in, shown as code, if any. */
  block?: string;
  commands: string[];
}

/** The commands that the converter turns into the template, for one platform. */
export function commandGroups(name: string): CommandGroup[] {
  const platform = supportedCommands().find((candidate) => candidate.name === name);
  return (platform?.places ?? [])
    .filter((place) => place.converted.length > 0)
    .map((place) => (/^Global/.test(place.place) ? { title: 'At the top level', commands: place.converted } : { title: 'Inside', block: place.place, commands: place.converted }));
}

/** The groups with only the commands that contain the text, ignoring case. */
export function filterGroups(groups: CommandGroup[], text: string): CommandGroup[] {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') return groups;
  return groups
    .map((group) => ({ ...group, commands: (group.block ?? '').toLowerCase().includes(wanted) ? group.commands : group.commands.filter((command) => command.toLowerCase().includes(wanted)) }))
    .filter((group) => group.commands.length > 0);
}
