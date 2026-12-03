import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

export interface ComplianceTab<T extends string> {
  id: T;
  label: string;
  description: string;
}

@Component({
  selector: 'app-compliance-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="workspace-navigation" role="tablist" [attr.aria-label]="label()" (keydown)="moveFocus($event)">
      @for (tab of tabs(); track tab.id) {
        <button type="button" role="tab" [id]="panelId() + '-' + tab.id"
          [attr.aria-controls]="panelId()" [attr.aria-label]="tab.label"
          [attr.aria-describedby]="panelId() + '-description-' + tab.id" [attr.aria-selected]="selected() === tab.id"
          [attr.tabindex]="selected() === tab.id ? 0 : -1" [class.active]="selected() === tab.id"
          [disabled]="disabled()" (click)="tabChange.emit(tab.id)">
          <strong>{{ tab.label }}</strong>
          <small [id]="panelId() + '-description-' + tab.id">{{ tab.description }}</small>
        </button>
      }
    </div>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .workspace-navigation {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
      overflow: visible;
      margin: 0;
    }
    .workspace-navigation button { min-width: 0; align-content: center; overflow-wrap: anywhere; }
    .workspace-navigation strong { font-size: .8125rem; }
    .workspace-navigation small { font-size: .6875rem; }
    .workspace-navigation button:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: -2px; }
    @media (max-width: 540px) {
      .workspace-navigation { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .workspace-navigation button { min-width: 0; min-height: 44px; padding: .5rem .65rem; }
      .workspace-navigation small {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
    }
  `
})
export class ComplianceTabsComponent<T extends string> {
  readonly label = input.required<string>();
  readonly panelId = input.required<string>();
  readonly tabs = input.required<readonly ComplianceTab<T>[]>();
  readonly selected = input.required<T>();
  readonly disabled = input(false);
  readonly tabChange = output<T>();

  moveFocus(event: KeyboardEvent): void {
    if (this.disabled() || !(event.currentTarget instanceof HTMLElement)) return;
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
    const current = tabs.findIndex(tab => tab === event.target);
    if (current < 0) return;
    const last = tabs.length - 1;
    const forward = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      case 'ArrowRight': next = (current + forward + tabs.length) % tabs.length; break;
      case 'ArrowLeft': next = (current - forward + tabs.length) % tabs.length; break;
      default: return;
    }
    event.preventDefault();
    tabs[next].focus();
    if (this.tabs()[next].id !== this.selected()) this.tabChange.emit(this.tabs()[next].id);
  }
}
