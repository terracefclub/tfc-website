import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter(),
      // The launcher isolates dev servers; the default stays available to sync/check.
      outDir: process.env.TERRACE_KIT_OUT_DIR ?? '.svelte-kit'
    })
  ],
  resolve: { tsconfigPaths: true },
  server: {
    watch: {
      // devenv profiles link into the Nix store, outside this application's source.
      followSymlinks: false,
      ignored: ['**/.devenv/**', '**/.direnv/**']
    }
  }
});
