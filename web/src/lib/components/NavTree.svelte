<script lang="ts">
  import type { NavItem } from '$lib/server/payload';
  import NavTree from './NavTree.svelte';
  let { items, onselect }: { items: NavItem[]; onselect?: () => void } = $props();
</script>

{#each items as item}
  {#if item.href}
    <a href={item.href} rel={item.external ? 'noopener noreferrer' : undefined} onclick={onselect}>{item.label}</a>
  {:else}
    <!-- A button so keyboard users can reach it, which opens its submenu. -->
    <button type="button" class="nav-heading">{item.label}</button>
  {/if}
  {#if item.children.length}
    <div class="nav-sub"><NavTree items={item.children} {onselect} /></div>
  {/if}
{/each}
