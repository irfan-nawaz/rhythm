import { Body, Controller, Get, Patch } from '@nestjs/common';
import { config } from '../../config.js';
import { CurrentUser } from '../common/auth.js';
import type { SessionUser } from '../common/session.js';
import { profileChanges, ProfileService, type ProfileChanges } from './profile.service.js';

@Controller('api/me')
export class MeController {
  constructor(private readonly profile: ProfileService) {}

  /** The profile, and whether this server has an assistant, so the app knows whether to offer it. */
  private async me(profile: Promise<object | undefined>) {
    return { user: { ...(await profile), assistant: config.assistant !== null } };
  }

  @Get()
  get(@CurrentUser() user: SessionUser) {
    return this.me(this.profile.get(user.id));
  }

  @Patch()
  update(@CurrentUser() user: SessionUser, @Body({ schema: profileChanges }) changes: ProfileChanges) {
    return this.me(this.profile.update(user, changes));
  }
}
