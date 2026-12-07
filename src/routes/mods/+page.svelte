<script lang="ts">
  import { m } from '#messages';
  import data from '#lib/assets/data/client-mods.json';
  import Button from '#lib/ui/Button/Button.svelte';
  import Card from '#lib/ui/Card/Card.svelte';
  import Icon from '#lib/ui/Icon/Icon.svelte';

  interface ModLink {
    label: string;
    kind: 'nexus' | 'release' | 'doc';
    url: string;
    size?: string;
  }

  interface ClientMod {
    id: string;
    name: string;
    author: string;
    required?: boolean;
    description: string;
    note?: string;
    files?: string[];
    links: ModLink[];
  }

  interface ModGroup {
    id: string;
    title: string;
    note?: string;
    mods: ClientMod[];
  }

  interface ClientModsData {
    gameVersion: string;
    server: string;
    installPath: string;
    updated: string;
    groups: ModGroup[];
  }

  const mods = data as unknown as ClientModsData;

  const title = $derived(m['mods.head']({ siteName: m.site_name_short() }));
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={m['mods.meta_description']()} />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={m['mods.meta_description']()} />
</svelte:head>

<main class="mx-auto w-full max-w-5xl px-4 pt-24 pb-20">
  <p class="text-xs font-medium tracking-[0.2em] text-gray-500 uppercase">
    {m['mods.eyebrow']({ version: mods.gameVersion })}
  </p>
  <h1 class="mt-2 text-3xl font-semibold sm:text-4xl">{m['mods.title']()}</h1>
  <p class="mt-3 max-w-3xl text-sm leading-relaxed text-gray-600 dark:text-gray-400">
    {m['mods.intro']({ server: mods.server })}
  </p>

  <Card class="mt-6 p-5">
    <h2 class="text-sm font-semibold tracking-wide uppercase">{m['mods.install_title']()}</h2>
    <ol class="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-gray-700 dark:text-gray-300">
      <li>{m['mods.install_1']()}</li>
      <li>
        {m['mods.install_2']()}
        <code class="rounded bg-gray-500/10 px-1.5 py-0.5 font-mono text-[0.78em]"
          >{mods.installPath}</code
        >
        {m['mods.install_2_suffix']()}
      </li>
      <li>{m['mods.install_3']()}</li>
    </ol>
    <div class="mt-4 flex items-start gap-2 text-xs text-gray-500">
      <Icon class="mt-0.5 icon-[material-symbols--warning-outline-rounded] shrink-0" size="xs" />
      <span>{m['mods.install_note']()}</span>
    </div>
  </Card>

  {#each mods.groups as group (group.id)}
    <section class="mt-10" aria-labelledby="mods-group-{group.id}">
      <h2 id="mods-group-{group.id}" class="text-lg font-semibold">{group.title}</h2>
      {#if group.note}
        <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">{group.note}</p>
      {/if}

      <div class="mt-4 space-y-3">
        {#each group.mods as mod (mod.id)}
          <Card class="p-5">
            <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h3 class="font-semibold">{mod.name}</h3>
                  <span class="text-xs text-gray-500">by {mod.author}</span>
                  {#if mod.required}
                    <span
                      class="rounded bg-orange-500/10 px-1.5 py-0.5 text-[0.65rem] font-semibold tracking-wide text-orange-600 uppercase dark:text-orange-400"
                      >{m['mods.required']()}</span
                    >
                  {/if}
                </div>
                <p class="mt-1.5 text-sm leading-relaxed text-gray-600 dark:text-gray-400">
                  {mod.description}
                </p>
                {#if mod.files?.length}
                  <div class="mt-2 flex flex-wrap gap-1.5">
                    {#each mod.files as file (file)}
                      <code class="rounded bg-gray-500/10 px-1.5 py-0.5 font-mono text-[0.7rem]"
                        >{file}</code
                      >
                    {/each}
                  </div>
                {/if}
                {#if mod.note}
                  <p class="mt-2 text-xs text-gray-500">{mod.note}</p>
                {/if}
              </div>

              <div class="flex shrink-0 flex-col gap-2 sm:items-end">
                {#each mod.links as link (link.url)}
                  {#if link.kind === 'nexus'}
                    <Button
                      tag="a"
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      variant="contained"
                      color="primary"
                      size="sm"
                    >
                      {m['mods.nexus']()}
                      <Icon class="ml-1 icon-[material-symbols--open-in-new-rounded]" size="xs" />
                    </Button>
                  {:else if link.kind === 'release'}
                    <a
                      href={link.url}
                      class="group flex w-full max-w-80 items-center gap-2 rounded-md px-3 py-2 text-left ring ring-gray-950/5 hover:bg-gray-500/5 dark:ring-white/10 dark:hover:bg-white/5"
                      download
                    >
                      <Icon
                        class="icon-[material-symbols--download-rounded] shrink-0 text-orange-500"
                        size="sm"
                      />
                      <span class="min-w-0 flex-1">
                        <span class="block font-mono text-[0.7rem] break-all">{link.label}</span>
                        {#if link.size}
                          <span class="block text-[0.65rem] text-gray-500">{link.size}</span>
                        {/if}
                      </span>
                    </a>
                  {:else}
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      data-sveltekit-reload
                      class="text-xs text-blue-600 underline underline-offset-2 hover:text-blue-500 dark:text-blue-400"
                    >
                      {link.label}
                    </a>
                  {/if}
                {/each}
              </div>
            </div>
          </Card>
        {/each}
      </div>
    </section>
  {/each}

  <p class="mt-12 text-xs text-gray-500">{m['mods.updated']({ date: mods.updated })}</p>
</main>
