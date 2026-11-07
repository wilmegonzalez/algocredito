import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { BrandService } from './core/brand.service';
import { ThemeService } from './core/theme.service';
import { NativeControlPopupService } from './shared/ui/popup/native-control-popup.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})
export class AppComponent {
  private readonly brand = inject(BrandService);

  /*
   * El tema se resuelve al arrancar, antes de que se pinte cualquier pantalla.
   * Hacerlo en cada componente dejaría un parpadeo claro al entrar en modo
   * oscuro.
   */
  constructor() {
    inject(ThemeService).initialize();
    inject(NativeControlPopupService).start();
  }

  /** Nombre de la aplicación, resuelto en tiempo de ejecución. */
  readonly title = this.brand.appName;
}
