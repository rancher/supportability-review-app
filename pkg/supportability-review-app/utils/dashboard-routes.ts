// Where the links of the dashboard and of its items lead

import { SR_APP_PAGES } from '../config/types';
import { createRoute } from './custom-routing';
import type { OverviewItem } from './overview';

export const REGISTRATION_LOCATION = { path: '/c/_/settings/registration' };

// The Engine page, on the run an item comes from
export function engineLocation(item?: OverviewItem): any {
  const location: any = createRoute(SR_APP_PAGES.HEALTH_ENGINE, {}, {});

  if (item?.runId) {
    location.query = { run: item.runId };
  }

  return location;
}

// The Liz page, with the question of an item filled in
export function lizLocation(item?: OverviewItem): any {
  const location: any = createRoute(SR_APP_PAGES.LIZ, {}, {});

  if (item?.lizPrompt) {
    location.query = { ask: item.lizPrompt };
  }

  return location;
}
