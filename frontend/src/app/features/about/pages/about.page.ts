import { CommonModule } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import {
  LucideLandmark as Landmark,
  LucideLifeBuoy as LifeBuoy,
  LucideMail as Mail,
  LucideBug as Bug,
  LucideScale as Scale,
  LucideFileText as FileText,
  LucideCookie as Cookie,
  LucideScrollText as ScrollText,
  LucideExternalLink as ExternalLink,
  LucideCopy as Copy,
  LucideInfo as Info
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { BrandService } from '../../../core/brand.service';
import { ToastService } from '../../../core/toast.service';
import { FRONTEND_VERSION } from '../../../core/build-info';
import {
  supportEntries,
  legalEntries,
  technicalFacts,
  supportReport,
  type AboutEntry,
  type TechnicalFact
} from '../domain/about.logic';

/**
 * Acerca de la aplicación: qué es, quién la hace, dónde se pide ayuda y qué
 * versión se está usando.
 *
 * Nada de lo que se enseña aquí está escrito en esta pantalla. El nombre, el
 * fabricante, los enlaces de soporte y los documentos legales vienen de la
 * configuración del servidor; las versiones, de las dos fuentes reales —el
 * paquete con el que se compiló el cliente y la release que sirve el API—.
 * Cocido en la vista, un cambio de URL legal obligaría a publicar una versión
 * nueva del producto, y la URL se quedaría sin corregir.
 */
@Component({
  standalone: true,
  imports: [CommonModule, IconComponent, PageHeaderComponent],
  templateUrl: './about.page.html',
  styleUrl: './about.page.scss'
})
export class AboutPage {
  private readonly brand = inject(BrandService);
  private readonly toast = inject(ToastService);
  readonly icons = {
    Landmark, LifeBuoy, Mail, Bug, Scale, FileText, Cookie, ScrollText,
    ExternalLink, Copy, Info
  };

  readonly appName = this.brand.appName;
  readonly about = this.brand.platformAbout;

  /** Quién desarrolla el producto. Sin configurar, no se inventa. */
  readonly vendorName = computed(() => this.about()?.vendor.name ?? '');
  readonly vendorUrl = computed(() => this.about()?.vendor.url ?? '');

  readonly tagline = 'Plataforma de gestión de créditos y préstamos';

  readonly description = computed(() =>
    `${this.appName()} es una plataforma desarrollada por ${this.vendorName()}`
    + ' para la gestión de créditos, préstamos, clientes, pagos y operaciones'
    + ' relacionadas.'
  );

  /** El año del pie de página sale del reloj, no de una constante. */
  readonly currentYear = new Date().getFullYear();

  readonly support = computed<AboutEntry[]>(() =>
    supportEntries(this.about()?.support ?? {})
  );

  readonly legal = computed<AboutEntry[]>(() =>
    legalEntries(this.about()?.legal ?? {}, this.vendorName())
  );

  readonly technical = computed<TechnicalFact[]>(() => technicalFacts({
    appName: this.appName(),
    frontendVersion: FRONTEND_VERSION,
    runtime: this.about()?.runtime
  }));

  /** La versión que se enseña arriba, junto al nombre del producto. */
  readonly productVersion = computed(() =>
    this.about()?.runtime.apiVersion ?? FRONTEND_VERSION
  );

  icon(name: string) {
    return (this.icons as Record<string, unknown>)[name];
  }

  /**
   * Copia al portapapeles lo que hace falta para abrir un caso de soporte.
   *
   * Son las mismas líneas que se enseñan debajo: versiones, compilación y
   * entorno. Ni sesión, ni identificadores de usuario, ni nada del servidor.
   */
  async copyForSupport(): Promise<void> {
    const texto = supportReport(this.technical());
    try {
      await navigator.clipboard.writeText(texto);
      this.toast.success('Información copiada para soporte.');
    } catch {
      // Sin permiso de portapapeles no se pierde el dato: sigue en pantalla.
      this.toast.error('No pudimos copiar; los datos siguen visibles abajo.');
    }
  }
}
