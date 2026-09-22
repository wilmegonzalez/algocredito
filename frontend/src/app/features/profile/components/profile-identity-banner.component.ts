import { Component, Input } from '@angular/core';
import { LucideShieldCheck as ShieldCheck } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { profileInitials } from '../domain/profile-page.presenters';
import type { UserProfile } from '../models/profile.models';

@Component({
  selector: 'app-profile-identity-banner',
  standalone: true,
  imports: [IconComponent],
  templateUrl: './profile-identity-banner.component.html',
  styleUrl: './profile-identity-banner.component.scss'
})
export class ProfileIdentityBannerComponent {
  @Input({ required: true }) profile!: UserProfile;
  readonly shieldCheck = ShieldCheck;

  get initials(): string { return profileInitials(this.profile.name); }
}
