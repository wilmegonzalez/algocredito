import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  DetailedReport,
  DetailedReportFilters,
  OperationalReport,
  ReportCatalog
} from '../models/reports.models';

@Injectable({ providedIn: 'root' })
export class ReportsApiService extends ApiClient {
  reports(filters: {
      from?: string;
      to?: string;
      productId?: string;
      status?: string;
      userId?: string;
      clientId?: string;
    }) {
      return this.http.get<OperationalReport>(`${this.base}/reports`, {
        params: this.optionalParams(filters)
      });
    }

  exportReports(
      format: 'pdf' | 'csv',
      filters: {
        from?: string;
        to?: string;
        productId?: string;
        status?: string;
        userId?: string;
        clientId?: string;
      }
    ) {
      return this.http.get(`${this.base}/reports/export`, {
        params: this.optionalParams({ ...filters, format }),
        responseType: 'blob'
      });
    }

  /**
   * Metadatos de todos los reportes, sin ejecutar ninguno.
   *
   * El servidor ya filtra por permiso y por si el módulo de Caja está
   * activo, así que lo que llega es exactamente lo que esta persona puede
   * abrir. La pantalla no vuelve a decidirlo: si lo decidiera por su cuenta,
   * acabaría enseñando tarjetas que al pulsarlas responden 404.
   */
  catalog() {
      return this.http.get<ReportCatalog>(`${this.base}/reports/catalog`);
    }

  /** Datos de un reporte concreto: resumen, filas y su página. */
  detailedReport(code: string, filters: Partial<DetailedReportFilters>) {
      return this.http.get<DetailedReport>(
        `${this.base}/reports/${code}`,
        { params: this.optionalParams({ ...filters, clientOptions: 'selected' }) }
      );
    }

  clientOptions(search: string, page: number) {
    return this.http.get<{ items: { id: string; name: string }[]; page: number; hasMore: boolean }>(
      `${this.base}/reports/client-options`, { params: { search, page } }
    );
  }

  /**
   * Exportación del reporte, resuelta en el servidor.
   *
   * `xlsx` es una hoja de cálculo de verdad, no un CSV renombrado, y `pdf`
   * usa la misma composición que el resto de los documentos del sistema.
   * Exporta el reporte **entero**, no la página que se está viendo.
   */
  exportDetailedReport(
      code: string,
      format: 'pdf' | 'xlsx',
      filters: Partial<DetailedReportFilters>
    ) {
      const { page, pageSize, ...rest } = filters;
      return this.http.get(`${this.base}/reports/${code}/export`, {
        params: this.optionalParams({ ...rest, format }),
        responseType: 'blob'
      });
    }
}
