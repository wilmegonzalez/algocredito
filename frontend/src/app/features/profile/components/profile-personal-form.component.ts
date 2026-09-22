import { Component, Input } from '@angular/core';
import {
  LucideBuilding2 as Building2,
  LucideShieldCheck as ShieldCheck,
  LucideUserRound as UserRound
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { UserProfile } from '../models/profile.models';

@Component({
  selector: 'app-profile-personal-form',
  standalone: true,
  imports: [IconComponent],
  templateUrl: './profile-personal-form.component.html',
  styleUrl: './profile-personal-form.component.scss'
})
/**
 * La identidad de la persona dentro de la empresa, en solo lectura.
 *
 * Antes esta tarjeta dejaba cambiar el nombre propio. Ese nombre es el que
 * firma préstamos y recibos y el que aparece en la auditoría: permitir que
 * cada quien lo reemplace deja los registros hablando de alguien que ya no se
 * llama así. Lo administra quien tiene permiso sobre el equipo.
 */
export class ProfilePersonalFormComponent {
  @Input({ required: true }) profile!: UserProfile;

  readonly icons = { Building2, ShieldCheck, UserRound };
}
