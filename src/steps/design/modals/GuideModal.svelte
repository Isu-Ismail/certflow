<script lang="ts">
  import Modal from '$lib/ui/Modal.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { toast } from '$lib/ui/toast.svelte';
  import { readPageSize } from '$lib/render/page';
  import { aiPrompt, GUIDE } from '$lib/templates/guide';
  import { design } from '../design.svelte';
  import { Copy } from '@lucide/svelte';

  let tab = $state<'rules' | 'prompt'>('rules');
  const size = $derived(design.active ? readPageSize(design.html) : { width: 1123, height: 794 });
  const prompt = $derived(aiPrompt(size, design.columns));
  const seg = (on: boolean) => `h-9 flex-1 text-sm font-semibold ${on ? 'bg-ink text-white' : 'bg-white hover:bg-step-soft'}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      toast('Prompt copied. Paste it into your AI assistant and describe the look you want.', 'success');
    } catch {
      toast('Could not copy. Select the text and copy it by hand.');
    }
  }
</script>

<Modal bind:open={design.guideOpen} title="How to write a design" size="lg">
  <div class="space-y-4">
    <p class="text-sm text-mute">A design is a normal HTML page. Write it in the <b class="text-ink">Code</b> view (or <b class="text-ink">Split</b>) and see it in <b class="text-ink">Preview</b>. The PDF is made from the same page, so these rules keep the text sharp and selectable.</p>

    <div class="inline-flex w-full overflow-hidden rounded-md border-2 border-ink" role="group" aria-label="Guide">
      <button class={seg(tab === 'rules')} aria-pressed={tab === 'rules'} onclick={() => (tab = 'rules')}>Rules: what you can use</button>
      <button class="{seg(tab === 'prompt')} border-l-2 border-ink" aria-pressed={tab === 'prompt'} onclick={() => (tab = 'prompt')}>Prompt for an AI</button>
    </div>

    {#if tab === 'rules'}
      <div class="space-y-5">
        {#each GUIDE as s (s.title)}
          <section>
            <h3 class="mb-1.5 text-base font-bold">{s.title}</h3>
            {#if s.good}
              <ul class="space-y-1 text-sm">
                {#each s.good as t (t)}<li class="flex gap-2"><span class="font-bold text-[#1a7f37]" aria-label="Use">✓</span><span>{t}</span></li>{/each}
              </ul>
            {/if}
            {#if s.avoid}
              <ul class="mt-1 space-y-1 text-sm">
                {#each s.avoid as t (t)}<li class="flex gap-2"><span class="font-bold text-[#d6361f]" aria-label="Avoid">✗</span><span>{t}</span></li>{/each}
              </ul>
            {/if}
            {#if s.note}<p class="mt-1.5 rounded-md border-2 border-ink bg-step-soft px-2.5 py-1.5 text-xs">{s.note}</p>{/if}
          </section>
        {/each}
      </div>
    {:else}
      <div class="space-y-2">
        <p class="text-sm text-mute">Copy this into ChatGPT, Claude or any AI assistant. Replace the line <span class="font-mono text-xs">[DESCRIBE THE LOOK HERE…]</span> with what you want. It already has this design's page size ({size.width} × {size.height}) and your data fields. Paste the answer into the <b class="text-ink">Code</b> view.</p>
        <textarea class="h-72 w-full rounded-md border-2 border-ink bg-white p-2.5 font-mono text-xs leading-relaxed" readonly value={prompt} onfocus={(e) => e.currentTarget.select()}></textarea>
      </div>
    {/if}
  </div>
  {#snippet footer()}
    {#if tab === 'prompt'}<Button variant="step" onclick={copy}><Copy class="size-4" />Copy prompt</Button>{/if}
    <Button variant="outline" onclick={() => (design.guideOpen = false)}>Close</Button>
  {/snippet}
</Modal>
