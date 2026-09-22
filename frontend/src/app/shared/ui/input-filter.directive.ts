import { Directive, ElementRef, HostListener, Input, inject } from '@angular/core';
import { sanitizeFilteredInput, type InputFilterMode } from '../utils/input-filter';

@Directive({
  selector: 'input[appInputFilter]',
  standalone: true
})
export class InputFilterDirective {
  private readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef);
  private correcting = false;

  @Input() appInputFilter: InputFilterMode = 'integer';

  @HostListener('keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    if (
      event.ctrlKey
      || event.metaKey
      || event.altKey
      || event.key.length !== 1
      || event.isComposing
    ) return;

    const input = this.element.nativeElement;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const proposed = `${input.value.slice(0, start)}${event.key}${input.value.slice(end)}`;
    if (sanitizeFilteredInput(proposed, this.appInputFilter) !== proposed) {
      event.preventDefault();
    }
  }

  @HostListener('beforeinput', ['$event'])
  onBeforeInput(event: InputEvent): void {
    if (
      event.isComposing
      || !event.data
      || event.inputType.startsWith('delete')
    ) return;

    const input = this.element.nativeElement;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const proposed = `${input.value.slice(0, start)}${event.data}${input.value.slice(end)}`;
    if (sanitizeFilteredInput(proposed, this.appInputFilter) !== proposed) {
      event.preventDefault();
    }
  }

  @HostListener('input')
  onInput(): void {
    if (this.correcting) return;
    const input = this.element.nativeElement;
    const sanitized = sanitizeFilteredInput(input.value, this.appInputFilter);
    if (sanitized === input.value) return;

    const cursor = sanitizeFilteredInput(
      input.value.slice(0, input.selectionStart ?? input.value.length),
      this.appInputFilter
    ).length;
    input.value = sanitized;
    if (input.type !== 'number') input.setSelectionRange(cursor, cursor);
    this.correcting = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    this.correcting = false;
  }
}
