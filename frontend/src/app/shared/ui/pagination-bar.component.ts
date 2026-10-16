import { Component, EventEmitter, Input, Output } from '@angular/core';
import {
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideChevronsLeft as ChevronsLeft,
  LucideChevronsRight as ChevronsRight
} from '@lucide/angular';
import { IconComponent } from './icon.component';

/**
 * Barra de páginas.
 *
 * El mismo bloque estaba copiado en nueve plantillas, cada una con su propio
 * texto en los botones. Reúne la estructura y, sobre todo, dice **cuántos
 * registros hay**: sin ese dato la persona no sabe si «página 1 de 1»
 * significa que hay tres clientes o que el filtro se comió a los demás.
 *
 * Con muchas páginas, avanzar de una en una es el único camino y llegar a la
 * doce son once clics. Por eso hay números, primera y última: se salta donde
 * haga falta y se vuelve al principio de un golpe. Los números aparecen solo
 * cuando hay más de una página, y los extremos solo cuando hay más de tres:
 * en una lista corta serían cuatro controles para no ir a ninguna parte.
 *
 * Se dibuja entera aquí, medidas incluidas. Las reglas `.pagination` de cada
 * pantalla no la alcanzan —este bloque pertenece a la plantilla del componente
 * y el encapsulado de Angular las deja fuera—, y lo mismo pasaba con
 * `.icon-button`, que no existe en la hoja global: donde la pantalla no lo
 * definía, los botones salían con el gris del navegador.
 */
@Component({
  selector: 'app-pagination-bar',
  standalone: true,
  imports: [IconComponent],
  template: `
    <div class="pagination">
      <span class="pagination-status">
        Página {{ page }} de {{ totalPages }}
        @if (total > 0) {
          <small class="pagination-total">· {{ countLabel }}</small>
        }
      </span>
      @if (totalPages > 1) {
      <span class="pagination-controls">
        @if (totalPages > 3) {
          <button
            class="page-step"
            type="button"
            [disabled]="page <= 1"
            (click)="pageChange.emit(1)"
            aria-label="Ir a la primera página"
            title="Primera página"
          >
            <lucide-icon [img]="icons.ChevronsLeft" [size]="16" />
          </button>
        }
        <button
          class="page-step"
          type="button"
          [disabled]="page <= 1"
          (click)="pageChange.emit(page - 1)"
          aria-label="Ir a la página anterior"
          [title]="page <= 1 ? 'Ya estás en la primera página' : 'Página anterior'"
        >
          <lucide-icon [img]="icons.ChevronLeft" [size]="16" />
        </button>
        <span class="page-numbers">
          @for (number of pageNumbers; track number) {
            <button
              type="button"
              class="page-number"
              [class.active]="number === page"
              [attr.aria-current]="number === page ? 'page' : null"
              [attr.aria-label]="'Ir a la página ' + number"
              (click)="pageChange.emit(number)"
            >{{ number }}</button>
          }
        </span>
        <button
          class="page-step"
          type="button"
          [disabled]="page >= totalPages"
          (click)="pageChange.emit(page + 1)"
          aria-label="Ir a la página siguiente"
          [title]="page >= totalPages ? 'Ya estás en la última página' : 'Página siguiente'"
        >
          <lucide-icon [img]="icons.ChevronRight" [size]="16" />
        </button>
        @if (totalPages > 3) {
          <button
            class="page-step"
            type="button"
            [disabled]="page >= totalPages"
            (click)="pageChange.emit(totalPages)"
            aria-label="Ir a la última página"
            title="Última página"
          >
            <lucide-icon [img]="icons.ChevronsRight" [size]="16" />
          </button>
        }
      </span>
      }
    </div>
  `,
  styles: [`
    /*
      La barra se dibuja entera aquí. Las reglas .pagination de cada pantalla
      no la alcanzan: este bloque pertenece a la plantilla del componente y el
      encapsulado de Angular las deja fuera, así que sin medidas propias
      quedaba un div suelto con el texto y los botones al aire.
    */
    .pagination {
      display: flex; flex-wrap: wrap; align-items: center;
      justify-content: space-between; gap: 10px;
      padding: 13px 4px 0; margin-top: 4px;
      color: var(--text-neutral-muted); font-size: 12px;
    }
    .pagination-status { margin-right: auto; font-variant-numeric: tabular-nums; }
    .pagination-total { color: var(--text-neutral-muted); font-size: 11px; }
    .pagination-controls { display: inline-flex; align-items: center; gap: 6px; }
    /*
      Los botones se visten aquí. La clase icon-button no existe en la hoja
      global:
      lo define cada pantalla a su manera, y donde no estaba definido salían
      los botones grises del navegador, que no se parecen a nada del resto.
    */
    .page-step {
      width: var(--ui-hit-target, 36px); height: var(--ui-hit-target, 36px); display: grid; place-items: center;
      border: 1px solid var(--border); border-radius: 9px;
      background: var(--bg-neutral-surface); color: var(--text-neutral-muted);
      cursor: pointer; transition: color .15s ease, border-color .15s ease, background .15s ease;
    }
    .page-step:hover:not(:disabled) {
      border-color: var(--border-accent-border);
      background: var(--bg-accent-subtle);
      color: var(--text-accent-strong);
    }
    .page-step:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: 1px; }
    /*
      Deshabilitado se apaga en vez de quedarse como un bloque relleno: un
      botón que no lleva a ninguna parte no debe pesar más que el número de
      página, que es la información.
    */
    .page-step:disabled {
      border-color: transparent; background: transparent;
      color: var(--text-neutral-soft); opacity: .5; cursor: not-allowed;
    }
    .page-numbers { display: inline-flex; align-items: center; gap: 4px; }
    .page-number {
      min-width: var(--ui-hit-target, 36px); height: var(--ui-hit-target, 36px); padding: 0 8px;
      border: 1px solid transparent; border-radius: 8px;
      background: transparent; color: var(--text-neutral-muted);
      font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums;
      cursor: pointer;
    }
    .page-number:hover { color: var(--text-accent-strong); background: var(--bg-accent-subtle); }
    .page-number:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: 1px; }
    .page-number.active {
      border-color: var(--border-accent-border);
      background: var(--bg-accent-subtle);
      color: var(--text-accent-strong);
    }
    @media (max-width: 700px) {
      /* En el teléfono los números sobran: quedan las flechas y los extremos. */
      .page-numbers { display: none; }
      .pagination-status { width: 100%; }
    }
  `]
})
export class PaginationBarComponent {
  @Input({ required: true }) page = 1;
  @Input({ required: true }) totalPages = 1;
  /** Total de registros que cumplen el filtro, no los de esta página. */
  @Input() total = 0;
  /** Cómo se llama lo que se cuenta: «clientes», «préstamos», «pagos». */
  @Input() noun = 'registros';
  /**
   * Cuántos registros entran en una página. Solo sirve para decir qué tramo
   * se está viendo («26–50 de 137»); sin él la barra se calla ese dato en vez
   * de inventarse un tramo que podría no coincidir con lo que hay en pantalla.
   */
  @Input() pageSize = 0;
  @Output() readonly pageChange = new EventEmitter<number>();

  readonly icons = { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight };

  /** «26–50 de 137 préstamos», o solo «137 préstamos» sin tamaño de página. */
  get countLabel(): string {
    const tramo = this.rangeLabel;
    return tramo
      ? `${tramo} de ${this.total} ${this.noun}`
      : `${this.total} ${this.noun}`;
  }

  /** «26–50»: el tramo de registros que se está viendo. */
  get rangeLabel(): string {
    if (this.pageSize <= 0 || this.total <= 0) return '';
    const desde = (this.page - 1) * this.pageSize + 1;
    if (desde > this.total) return '';
    const hasta = Math.min(desde + this.pageSize - 1, this.total);
    return `${desde}–${hasta}`;
  }

  /**
   * Hasta cinco números alrededor del actual.
   *
   * Con ochocientas páginas no caben todas, y una lista que se desborda no
   * ayuda a saltar: se enseña una ventana que siempre incluye la página en la
   * que se está, pegada al extremo cuando se está cerca de él.
   */
  get pageNumbers(): number[] {
    const total = Math.max(1, this.totalPages);
    const ventana = Math.min(5, total);
    let primera = Math.max(1, this.page - Math.floor(ventana / 2));
    if (primera + ventana - 1 > total) primera = total - ventana + 1;
    return Array.from({ length: ventana }, (_, indice) => primera + indice);
  }
}
