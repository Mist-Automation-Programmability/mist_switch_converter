import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, OnInit, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommandGroup, commandGroups, filterGroups, Platform, PLATFORMS } from './platforms';

/**
 * The supported platforms: for each, how to save its configuration and the commands that
 * the converter turns into the template. Opens from the header and from the start page.
 * The commands are read from the rule tables of the converter, so they are the ones applied.
 */
@Component({
  selector: 'app-how-it-works',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.Default,
  template: `
    <div class="overlay" (click)="close.emit()"></div>
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="how-title" #dialog tabindex="-1">
      <div class="dialog-head">
        <h1 id="how-title">Supported platforms</h1>
        <button type="button" class="secondary-button" (click)="close.emit()">Close</button>
      </div>

      <div class="pills" role="tablist" aria-label="Platform">
        @for (entry of platforms; track entry.name) {
          <button type="button" role="tab" class="filter-pill" [class.selected]="entry === platform" [attr.aria-selected]="entry === platform" (click)="choose(entry)">
            <span class="vendor-square" [class]="'vendor-square ' + entry.vendor" aria-hidden="true"></span>{{ entry.name }}
          </button>
        }
      </div>
      <p class="muted small">Cisco NX-OS is not supported.</p>

      <section aria-labelledby="save-title">
        <h2 id="save-title">Save the configuration</h2>
        <p class="muted">Type these commands on the switch, then save their output in one text file per switch.</p>
        <div class="save-commands">
          @for (command of platform.save; track command) {
            <code>{{ command }}</code>
          }
        </div>
        <p class="muted small">{{ platform.note }}</p>
      </section>

      <section aria-labelledby="commands-title">
        <h2 id="commands-title">Commands that become the template</h2>
        <p class="muted">The converter turns these commands into networks, port profiles and settings. Other lines are left out: open a file in the page to see which of its lines were used.</p>
        <p class="muted small">A word in angle brackets is a value, such as &lt;id&gt; for a VLAN id. ... stands for the rest of the line.</p>
        <label class="filter wide">
          <span class="sr-only">Filter the commands</span>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-4-4"></path></svg>
          <input type="search" placeholder="Filter, for example vlan or radius" [(ngModel)]="filter" (ngModelChange)="refresh()" />
        </label>
        @for (group of shown; track group.title + (group.block ?? '')) {
          <h3>{{ group.title }}@if (group.block) {{{ ' ' }}<code>{{ group.block }}</code>}</h3>
          <ul class="command-list">
            @for (command of group.commands; track command) {
              <li><code>{{ command }}</code></li>
            }
          </ul>
        }
        @if (shown.length === 0) {
          <p class="muted">No command contains "{{ filter }}".</p>
        }
      </section>

      <section class="about">
        <p class="muted small">Your configuration files are not sent anywhere: the conversion runs in this browser.</p>
        @if (githubUrl || dockerUrl) {
          <p class="links">
            @if (githubUrl) {
              <a [href]="githubUrl" target="_blank" rel="noopener">Source code on GitHub</a>
            }
            @if (dockerUrl) {
              <a [href]="dockerUrl" target="_blank" rel="noopener">Docker image</a>
            }
          </p>
        }
      </section>
    </div>
  `,
})
export class HowItWorksComponent implements OnInit, AfterViewInit {
  @Input() githubUrl = '';
  @Input() dockerUrl = '';
  /** The vendor of the platform shown first. */
  @Input() vendor: Platform['vendor'] = 'cisco';
  @Output() close = new EventEmitter<void>();
  @ViewChild('dialog') dialog: ElementRef<HTMLElement>;

  readonly platforms = PLATFORMS;
  platform: Platform = PLATFORMS[0];
  filter = '';
  shown: CommandGroup[] = [];
  private groups: CommandGroup[] = [];

  ngOnInit(): void {
    this.choose(PLATFORMS.find((entry) => entry.vendor === this.vendor) ?? PLATFORMS[0]);
  }

  ngAfterViewInit(): void {
    this.dialog.nativeElement.focus();
  }

  choose(platform: Platform): void {
    this.platform = platform;
    this.groups = commandGroups(platform.name);
    this.refresh();
  }

  refresh(): void {
    this.shown = filterGroups(this.groups, this.filter);
  }
}
