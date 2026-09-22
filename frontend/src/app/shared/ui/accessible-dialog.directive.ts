import {
  AfterViewInit,
  Directive,
  ElementRef,
  HostBinding,
  HostListener,
  OnDestroy
} from '@angular/core';

@Directive({
  selector: '[role="dialog"],[role="alertdialog"]',
  standalone: true
})
export class AccessibleDialogDirective implements AfterViewInit, OnDestroy {
  @HostBinding('attr.tabindex') readonly tabindex = '-1';
  private previousFocus: HTMLElement | null = null;

  constructor(private readonly element: ElementRef<HTMLElement>) {}

  ngAfterViewInit(): void {
    this.previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    queueMicrotask(() => {
      const target = this.focusableElements()[0] ?? this.element.nativeElement;
      target.focus();
    });
  }

  ngOnDestroy(): void {
    if (this.previousFocus?.isConnected) this.previousFocus.focus();
  }

  @HostListener('keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      const close = this.element.nativeElement.querySelector<HTMLElement>(
        '[data-dialog-close], .close-button, .confirm-close'
      );
      if (close) {
        event.preventDefault();
        close.click();
      }
      return;
    }
    if (event.key !== 'Tab') return;

    const elements = this.focusableElements();
    if (!elements.length) {
      event.preventDefault();
      this.element.nativeElement.focus();
      return;
    }
    const first = elements[0];
    const last = elements[elements.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  private focusableElements(): HTMLElement[] {
    return Array.from(this.element.nativeElement.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), '
      + 'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((element) => !element.hasAttribute('hidden') && element.offsetParent !== null);
  }
}

