<script lang="ts">
  import { onMount } from 'svelte';
  import type { NavItem } from '$lib/server/payload';
  import NavTree from './NavTree.svelte';
  let { item, onselect }: { item: NavItem; onselect?: () => void } = $props();
  const id = $props.id();
  let open = $state(false), enhanced = $state(false);
  let group: HTMLDivElement, toggle: HTMLButtonElement;
  // Until this runs (or without JavaScript) the stylesheet opens the submenu on hover and focus instead.
  onMount(() => { enhanced = true; });
  function select() { open = false; onselect?.(); }
  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation(); // Escape closes this submenu first, not the whole phone menu.
    open = false;
    toggle.focus();
  }
  // In the phone layout (see nav.css) submenus push what follows down, so closing one as focus leaves would move the
  // next target from under the finger before its click lands.
  const inFlow = () => window.matchMedia('(max-width: 900px)').matches;
  function leave(event: FocusEvent) {
    if (!inFlow() && event.relatedTarget && !group.contains(event.relatedTarget as Node)) open = false;
  }
  function outside(event: Event) {
    if (open && !group.contains(event.target as Node)) open = false;
  }
</script>

<!-- iOS sends no click to the window for a tap on plain content, so wide touch screens also close on pointerup. -->
<svelte:window onclick={outside} onpointerup={(event) => { if (event.pointerType === 'touch' && !inFlow()) outside(event); }} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="nav-group" class:enhanced class:open bind:this={group} onkeydown={keydown} onfocusout={leave}>
  {#if item.href}
    <a href={item.href} rel={item.external ? 'noopener noreferrer' : undefined} onclick={select}>{item.label}</a>
  {/if}
  <button bind:this={toggle} type="button" class="nav-toggle" aria-expanded={open} aria-controls={id}
    aria-label={item.href ? `${item.label} submenu` : undefined} onclick={() => open = !open}>
    {#if !item.href}<span>{item.label}</span>{/if}<span aria-hidden="true">▾</span>
  </button>
  <div class="nav-sub" {id}><NavTree items={item.children} onselect={select} /></div>
</div>
