import { Component, Input } from '@angular/core';
import { LucideDynamicIcon, type LucideIconInput } from '@lucide/angular';

@Component({
  selector: 'lucide-icon',
  standalone: true,
  imports: [LucideDynamicIcon],
  template: `<svg [lucideIcon]="img" [size]="size"></svg>`,
  styles: [`:host { display: inline-flex; line-height: 0; } svg { display: block; }`]
})
export class IconComponent {
  @Input({ required: true }) img!: LucideIconInput;
  @Input() size: string | number = 24;
}
