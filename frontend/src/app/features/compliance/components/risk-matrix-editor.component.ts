import { ChangeDetectionStrategy, Component, OnInit, input, output } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RISK_FACTORS, RISK_PROCEDURES, RISK_RATINGS, parseMatrixContent, parseKybMatrixContent, type RiskBand, type RiskFactor, type RiskOption } from '../domain/risk.models';

type OptionDraft = Omit<RiskOption, 'points'> & { points: number | null };
type BandDraft = Omit<RiskBand, 'maxScore' | 'reviewDays' | 'minimumEvidence' | 'rating' | 'procedure'> & {
  maxScore: number | null; reviewDays: number | null; minimumEvidence: number | null;
  rating: RiskBand['rating'] | ''; procedure: RiskBand['procedure'] | '';
};

@Component({
  selector: 'app-risk-matrix-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NgTemplateOutlet],
  templateUrl: './risk-matrix-editor.component.html',
  styles: [`
    :host { display: grid; gap: .7rem; min-width: 0; }
    fieldset { display: grid; gap: .6rem; min-width: 0; border: 1px solid var(--border); border-radius: .5rem; }
    .row { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,9rem),1fr)); align-items: end; gap: .55rem; }
    label { display: grid; gap: .25rem; min-width: 0; }
    button { justify-self: start; }
    p { margin: 0; }
  `]
})
export class RiskMatrixEditorComponent implements OnInit {
  readonly content = input('');
  readonly company = input(false);
  readonly definitionChange = output<string>();
  readonly factors = RISK_FACTORS;
  readonly ratings = RISK_RATINGS;
  readonly procedures = RISK_PROCEDURES;
  readonly ratingKeys = Object.keys(RISK_RATINGS) as RiskBand['rating'][];
  readonly procedureKeys = Object.keys(RISK_PROCEDURES) as RiskBand['procedure'][];
  readonly standalone = { standalone: true };
  readonly rows: Record<RiskFactor, OptionDraft[]> = { client: [], product: [], channel: [], jurisdiction: [], activity: [] };
  bands: BandDraft[] = [];
  companyFactors: { key: string; label: string; options: OptionDraft[] }[] = [];
  unreadable = false;

  ngOnInit() {
    const matrix = this.company() ? parseKybMatrixContent(this.content()) : parseMatrixContent(this.content());
    this.unreadable = !!this.content().trim() && !matrix;
    if (matrix) {
      if (matrix.schema === 'compliance-kyb-risk-v1') {
        this.companyFactors = Object.entries(matrix.factors).map(([key, options]) => ({
          key, label: matrix.labels?.[key] ?? '', options: options.map(row => ({ ...row }))
        }));
      } else {
        for (const { key } of this.factors) this.rows[key] = matrix.factors[key].map(row => ({ ...row }));
      }
      this.bands = matrix.bands.map(row => ({ ...row }));
    }
  }

  addFactor() {
    this.companyFactors.push({ key: '', label: '', options: [] });
    this.publish();
  }

  removeFactor(index: number) {
    this.companyFactors.splice(index, 1);
    this.publish();
  }

  addOption(options: OptionDraft[]) {
    options.push({ key: '', label: '', points: null });
    this.publish();
  }

  removeOption(options: OptionDraft[], index: number) {
    options.splice(index, 1);
    this.publish();
  }

  addBand() {
    this.bands.push({ maxScore: null, rating: '', procedure: '', reviewDays: null, requirements: '', minimumEvidence: null });
    this.publish();
  }

  removeBand(index: number) {
    this.bands.splice(index, 1);
    this.publish();
  }

  publish() {
    if (!this.company()) {
      this.definitionChange.emit(JSON.stringify({ schema: 'compliance-risk-v1', factors: this.rows, bands: this.bands }));
      return;
    }
    const factors = this.companyFactors;
    const validKeys = factors.length > 0 && factors.every(factor => /^[a-z][a-z0-9_]{1,39}$/.test(factor.key))
      && new Set(factors.map(factor => factor.key)).size === factors.length;
    this.definitionChange.emit(validKeys ? JSON.stringify({
      schema: 'compliance-kyb-risk-v1',
      factors: Object.fromEntries(factors.map(factor => [factor.key, factor.options])),
      labels: Object.fromEntries(factors.filter(factor => factor.label.trim()).map(factor => [factor.key, factor.label.trim()])),
      bands: this.bands
    }) : '');
  }
}
