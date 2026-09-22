import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  Employee,
  EmployeeAdvance,
  EmployeeDocument,
  EmployeeHistoryEntry,
  EmployeesPage
} from '../models/employees.models';
import type { PayrollConcept } from '../models/payroll.models';
import type {
  PayrollPeriod,
  PayrollPeriodDetail,
  PayrollPeriodsPage
} from '../models/payroll.models';

@Injectable({ providedIn: 'root' })
export class EmployeesApiService extends ApiClient {
  employees(filters: {
      q?: string;
      status?: string;
      branchId?: string;
      department?: string;
      contractExpiringInDays?: number | '';
      page?: number;
      limit?: number;
    } = {}) {
      return this.http.get<EmployeesPage>(`${this.base}/employees`, {
        params: this.optionalParams({
          ...filters,
          contractExpiringInDays: filters.contractExpiringInDays || ''
        })
      });
    }

  employee(employeeId: string) {
      return this.http.get<Employee>(`${this.base}/employees/${employeeId}`);
    }

  createEmployee(body: Record<string, unknown>) {
      return this.http.post<Employee>(`${this.base}/employees`, body);
    }

  updateEmployee(employeeId: string, body: Record<string, unknown>) {
      return this.http.patch<Employee>(`${this.base}/employees/${employeeId}`, body);
    }

  /** Ruta y permiso propios: mover un sueldo no es editar la ficha. */
  changeSalary(employeeId: string, body: {
      baseSalary: number;
      currency: string;
      effectiveOn: string;
      reason: string;
    }) {
      return this.http.put<Employee>(
        `${this.base}/employees/${employeeId}/salary`, body
      );
    }

  terminate(employeeId: string, body: { terminatedOn: string; reason: string }) {
      return this.http.post<Employee>(
        `${this.base}/employees/${employeeId}/termination`, body
      );
    }

  reactivate(employeeId: string, body: { reason: string }) {
      return this.http.post<Employee>(
        `${this.base}/employees/${employeeId}/reactivation`, body
      );
    }

  history(employeeId: string) {
      return this.http.get<EmployeeHistoryEntry[]>(
        `${this.base}/employees/${employeeId}/history`
      );
    }

  documents(employeeId: string, includeArchived = false) {
      return this.http.get<EmployeeDocument[]>(
        `${this.base}/employees/${employeeId}/documents`,
        { params: new HttpParams().set('includeArchived', includeArchived) }
      );
    }

  /**
   * Sube el archivo como bytes crudos.
   *
   * Los metadatos van en cabeceras porque el cuerpo **es** el archivo: el
   * servidor lo valida por su contenido real, no por la extensión ni por el
   * `content-type` que declare el navegador. El título se codifica porque un
   * nombre con tildes no viaja en una cabecera HTTP.
   */
  uploadDocument(
      employeeId: string,
      file: File,
      metadata: { documentType: string; title: string }
    ) {
      return this.http.post<EmployeeDocument>(
        `${this.base}/employees/${employeeId}/documents`,
        file,
        {
          headers: {
            'Content-Type': file.type,
            'X-Original-File-Name': encodeURIComponent(file.name),
            'X-Document-Type': metadata.documentType,
            'X-Document-Title': encodeURIComponent(metadata.title)
          }
        }
      );
    }

  archiveDocument(employeeId: string, documentId: string, reason: string) {
      return this.http.post<{ id: string }>(
        `${this.base}/employees/${employeeId}/documents/${documentId}/archive`,
        { reason }
      );
    }

  advances(employeeId: string) {
      return this.http.get<EmployeeAdvance[]>(
        `${this.base}/payroll/employees/${employeeId}/advances`
      );
    }

  grantAdvance(body: {
      employeeId: string;
      grantedOn: string;
      amount: number;
      currency: string;
      installments: number;
      reason: string;
    }) {
      return this.http.post<{ id: string }>(`${this.base}/payroll/advances`, body);
    }

  concepts() {
      return this.http.get<PayrollConcept[]>(`${this.base}/payroll/concepts`);
    }

  createConcept(body: Record<string, unknown>) {
      return this.http.post<{ id: string }>(`${this.base}/payroll/concepts`, body);
    }

  /**
   * Siembra los conceptos de un país.
   *
   * El servidor no toca los que ya existen con el mismo código, así que
   * aplicarla dos veces deja lo mismo que aplicarla una.
   */
  applyConceptPreset(preset: 'DO') {
      return this.http.post<{
        preset: string;
        created: string[];
        alreadyPresent: string[];
        warning: string;
      }>(`${this.base}/payroll/concepts/preset`, { preset });
    }

  updateConcept(conceptId: string, body: Record<string, unknown>) {
      return this.http.patch<{ id: string }>(
        `${this.base}/payroll/concepts/${conceptId}`, body
      );
    }

  payrollPeriods(filters: {
      status?: string;
      branchId?: string;
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
    } = {}) {
      return this.http.get<PayrollPeriodsPage>(
        `${this.base}/payroll/periods`,
        { params: this.optionalParams(filters) }
      );
    }

  payrollPeriod(periodId: string) {
      return this.http.get<PayrollPeriodDetail>(
        `${this.base}/payroll/periods/${periodId}`
      );
    }

  createPayrollPeriod(body: Record<string, unknown>) {
      return this.http.post<PayrollPeriod>(`${this.base}/payroll/periods`, body);
    }

  calculatePayroll(periodId: string, body: Record<string, unknown> = {}) {
      return this.http.post<PayrollPeriodDetail>(
        `${this.base}/payroll/periods/${periodId}/calculation`, body
      );
    }

  reviewPayroll(periodId: string, body: { notes?: string } = {}) {
      return this.http.post<PayrollPeriodDetail>(
        `${this.base}/payroll/periods/${periodId}/review`, body
      );
    }

  approvePayroll(periodId: string, body: { notes?: string } = {}) {
      return this.http.post<PayrollPeriodDetail>(
        `${this.base}/payroll/periods/${periodId}/approval`, body
      );
    }

  closePayroll(periodId: string, body: { notes?: string } = {}) {
      return this.http.post<PayrollPeriodDetail>(
        `${this.base}/payroll/periods/${periodId}/closure`, body
      );
    }

  cancelPayroll(periodId: string, body: { reason: string }) {
      return this.http.post<PayrollPeriodDetail>(
        `${this.base}/payroll/periods/${periodId}/cancellation`, body
      );
    }

  /** El período entero en Excel, no la página que se ve. */
  exportPayroll(periodId: string) {
      return this.http.get(`${this.base}/payroll/periods/${periodId}/export`, {
        responseType: 'blob'
      });
    }

  /** El volante en PDF, armado desde la copia guardada al calcular. */
  payslipPdf(periodId: string, itemId: string) {
      return this.http.get(
        `${this.base}/payroll/periods/${periodId}/payslips/${itemId}`,
        {
          params: new HttpParams().set('format', 'pdf'),
          responseType: 'blob'
        }
      );
    }

  payslip(periodId: string, itemId: string) {
      return this.http.get<Record<string, unknown>>(
        `${this.base}/payroll/periods/${periodId}/payslips/${itemId}`
      );
    }
}
