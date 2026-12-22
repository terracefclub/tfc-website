// What the Kinsta backup ZIP adds is handled by separate steps after the plan (media originals, upload links, menus and
// settings; see docs/wordpress-import.md). This block only records in the plan summary which step covers each item.
export interface ExtensionHooks {
  /** Static status block written to the plan summary so reports always say what a later step covers. */
  status(): { mediaBytes: string; menus: string; pluginSettings: string; uploadLinkRewrite: string };
}

export const noExtensions: ExtensionHooks = {
  status: () => ({ mediaBytes: 'attach-media-step', menus: 'site-settings-report', pluginSettings: 'site-settings-report', uploadLinkRewrite: 'finish-media-step' }),
};
