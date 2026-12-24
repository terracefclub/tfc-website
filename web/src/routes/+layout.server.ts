import * as env from '$app/env/private';
import { contentMode } from '$lib/server/content';
import { sharedNavigation } from '$lib/server/navigation';
import type { Navigation } from '$lib/server/payload';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
  // The sample site keeps its built-in links; menus come from the CMS only.
  const navigation: Navigation = env.CMS_ORIGIN && contentMode(locals.localPreview, env) === 'cms'
    ? await sharedNavigation(env.CMS_ORIGIN, env.CMS_PUBLIC_ORIGIN).catch(() => ({}))
    : {};
  return { localPreview: locals.localPreview, navigation };
};
