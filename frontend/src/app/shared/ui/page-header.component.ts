import { Component, Input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideArrowLeft as ArrowLeft } from '@lucide/angular';
import { IconComponent } from './icon.component';

/**
 * Encabezado de pantalla.
 *
 * Reúne la estructura que todas las vistas repetían a mano —enlace de
 * vuelta, antetítulo, título, descripción y acciones a la derecha— en un
 * solo sitio. Toda pantalla sigue el mismo orden:
 *
 *     ← Volver a …                (solo en fichas y detalles)
 *     ANTETÍTULO
 *     Título                                   [secundaria] [primaria]
 *     Descripción breve
 *
 * **No trae estilos propios a propósito.** El aspecto ya estaba definido en
 * `.page-heading` de la hoja global, y darle aquí sus propias medidas
 * convertía a este componente en una segunda apariencia: la pantalla que lo
 * usara se vería distinta de las demás, que es justo lo que venía a evitar.
 * Emite el mismo marcado y hereda el mismo estilo.
 *
 * Las acciones se proyectan por contenido, así que cada pantalla sigue
 * poniendo los botones que le corresponden. Una descripción con partes
 * condicionales se proyecta con `slot="description"`.
 */
@Component({
  selector: 'app-page-header',
  standalone: true,
  imports: [RouterLink, IconComponent],
  template: `
    @if (backLink) {
      <a class="back-link" [routerLink]="backLink">
        <lucide-icon [img]="icons.ArrowLeft" [size]="15" /> {{ backLabel || 'Volver' }}
      </a>
    }
    <div class="page-heading">
      <div class="page-heading-copy">
        @if (eyebrow) { <span class="eyebrow">{{ eyebrow }}</span> }
        <h1>{{ title }}</h1>
        @if (description) { <p>{{ description }}</p> }
        <ng-content select="[slot=description]" />
      </div>
      <div class="heading-actions">
        <ng-content />
      </div>
    </div>
  `,
  styles: [`
    /* El antetítulo es un bloque: si no, título y antetítulo van en la misma
       línea. El resto de medidas viene de la hoja global. */
    .eyebrow { display: block; margin-bottom: 4px; text-transform: uppercase; }
    .heading-actions:empty { display: none; }
    /*
      Varias pantallas ya envolvían sus botones en heading-actions. Al
      proyectarlos quedan dos contenedores iguales anidados y el espaciado se
      duplica; display contents deja que los botones sean hijos directos del
      de fuera sin tocar sus plantillas.
    */
    .heading-actions .heading-actions { display: contents; }
  `]
})
export class PageHeaderComponent {
  @Input() eyebrow = '';
  @Input({ required: true }) title = '';
  @Input() description = '';
  /** Ruta del enlace de vuelta, en fichas y detalles. */
  @Input() backLink: string | unknown[] | null = null;
  /** Texto del enlace de vuelta: «Volver a clientes». */
  @Input() backLabel = '';

  readonly icons = { ArrowLeft };
}
