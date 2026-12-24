<script lang="ts">
  import '../app.css';
  import NavGroup from '$lib/components/NavGroup.svelte';
  import NavTree from '$lib/components/NavTree.svelte';
  import type { LayoutData } from './$types';
  export let data: LayoutData;
  let menuOpen = false;
  let menuButton: HTMLButtonElement;
  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && menuOpen) {
      menuOpen = false;
      menuButton?.focus();
    }
  }
  const links = [
    { href: '/events/', label: 'Events' },
    { href: '/newsletter/', label: 'Newsletter' },
    { href: '/initiatives/', label: 'Initiatives' },
    { href: '/about/', label: 'About' },
    { href: '/merchandise/', label: 'Shop' },
    { href: '/members/', label: 'Members' }
  ];
</script>

<svelte:window onkeydown={handleKeydown} />

<svelte:head>
  <title>Terrace F. Club — Food is love</title>
  <meta name="description" content="Terrace F. Club: food, live music, art, and a community of current members and alumni at 62 Washington Road." />
  {#if Object.keys(data.navigation ?? {}).length}<link rel="stylesheet" href="/nav.css" />{/if}
</svelte:head>

<a class="skip-link" href="#main">Skip to content</a>
<div class="topline">
  {#if data.localPreview}
    <form method="POST" style="margin-right: 16px" action={data.localPreview.published ? '/preview/source/samples/' : '/preview/source/published/'}>
      <button type="submit" style="background: none; color: inherit; border: 0; padding: 0; font: inherit; font-size: .8rem; min-height: 24px; text-decoration: underline; cursor: pointer">
        {data.localPreview.published ? 'View sample site' : 'View published site'}
      </button>
    </form>
    <a href={data.localPreview.editorSignIn} rel="external noreferrer" style="font-size: .8rem; line-height: 24px; text-decoration: underline">Editor sign-in</a>
  {:else}
    <span>62 WASHINGTON ROAD · PRINCETON, NJ</span><span>EVERY TERRAN IS A TERRAN</span>
  {/if}
</div>
<header class="site-header">
  <div class="header-inner shell">
    <a class="brand" href="/" aria-label="Terrace F. Club home" onclick={() => menuOpen = false}>
      <img class="brand-emblem" src="/culture/club-badge.png" alt="" width="44" height="44" />
      <span class="brand-name">TERRACE <small>F. CLUB</small></span>
    </a>
    <button bind:this={menuButton} class="menu-toggle" type="button" aria-controls="primary-nav" aria-expanded={menuOpen} onclick={() => menuOpen = !menuOpen}>
      <span>{menuOpen ? 'Close' : 'Menu'}</span><span class="menu-icon" aria-hidden="true">{menuOpen ? '×' : '☰'}</span>
    </button>
    <nav class:open={menuOpen} id="primary-nav" aria-label="Primary navigation">
      {#if data.navigation?.header}
        {#each data.navigation?.header as item}
          {#if item.children.length}
            <NavGroup {item} onselect={() => menuOpen = false} />
          {:else}
            <NavTree items={[item]} onselect={() => menuOpen = false} />
          {/if}
        {/each}
      {:else}
        {#each links as link}<a href={link.href} onclick={() => menuOpen = false}>{link.label}</a>{/each}
      {/if}
      <a class="nav-donate" href="/donate/" onclick={() => menuOpen = false}>Support Terrace <span aria-hidden="true">↗</span></a>
    </nav>
  </div>
</header>

<main id="main"><slot /></main>

<footer class="site-footer">
  <div class="shell footer-grid">
    <div>
      <div class="footer-brand">TERRACE <span>F. CLUB</span></div>
      <p>An eating club. A music venue. A place that stays with you.<br />62 Washington Road, Princeton.</p>
      <div class="footer-motto">FOOD = LOVE</div>
    </div>
    <div>
      <h2>Find your way</h2>
      {#if data.navigation?.['footer-primary']}
        <NavTree items={data.navigation?.['footer-primary']} />
      {:else}
        <a href="/events/">Events</a><a href="/news/">News</a><a href="/newsletter/">Newsletter</a><a href="/initiatives/">Initiatives</a><a href="/about/">Our story</a><a href="/shows-archive/">Shows archive</a>
      {/if}
    </div>
    <div>
      <h2>Stay close</h2>
      {#if data.navigation?.['footer-secondary']}
        <NavTree items={data.navigation?.['footer-secondary']} />
      {:else}
        <a href="/members/">Member community</a><a href="/donate/">Give to Terrace</a><a href="/merchandise/">Merchandise</a><a href="/contact/">Contact</a>
      {/if}
      <a href="mailto:info@princetonterraceclub.org">info@princetonterraceclub.org</a>
    </div>
  </div>
  <div class="shell footer-bottom"><span>© {new Date().getFullYear()} Princeton Terrace Club</span><span>Every Terran is a Terran.</span></div>
</footer>
