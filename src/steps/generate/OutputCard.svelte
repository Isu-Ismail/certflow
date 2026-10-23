<script lang="ts">
  import Seg from '$lib/ui/Seg.svelte';
  import Card from './Card.svelte';
  import { gen } from './gen.svelte';
  import { DEFAULT_SETTINGS, type GenSettings } from '$lib/generate/plan';

  const changed = $derived(JSON.stringify($state.snapshot(gen.settings)) !== JSON.stringify(DEFAULT_SETTINGS));
  const vector = $derived(gen.settings.renderer === 'vector');
  const bleedMax = 10;
  const setBleed = (v: string) => gen.update({ bleed: Math.min(bleedMax, Math.max(0, Number(v) || 0)) }, true);
</script>

<Card
  title="Quality and names"
  tip="Vector draws the page as real text and shapes: sharp at any zoom, small files, and the words can be selected and searched. Only what a PDF cannot draw (rotation, filters, masks…) becomes a picture, and Sharpness sets how fine those pictures are. The file path says where each PDF goes inside output/."
  steps={['Vector + Standard is right for most prints.', 'For a print shop choose CMYK colours, a bleed (usually 3 mm) and crop marks.', 'In the path, {batch} {group} {id} {design} {list} are filled in for you. Leave it empty for the default.']}
>
  <div class="space-y-1">
    <span class="text-sm font-semibold">Page is drawn by</span>
    <Seg
      label="Who draws the page"
      disabled={gen.running}
      value={gen.settings.renderer}
      options={[
        { value: 'vector', label: 'Vector (sharp)', title: 'Real text in embedded fonts and vector shapes: sharp at any zoom, small files, text can be selected' },
        { value: 'browser', label: 'Picture', title: 'The browser photographs the whole page: exact for any effect, but the page is a picture' },
        { value: 'html2canvas', label: 'Picture (older)', title: 'An older library that redraws the page by hand: gradient text becomes solid blocks and some effects are missing' },
      ]}
      onchange={(v) => gen.update({ renderer: v as GenSettings['renderer'] }, true)}
    />
  </div>

  <div class="flex flex-wrap items-center gap-2">
    <span class="text-sm font-semibold" title={vector ? 'How finely the parts drawn as pictures are made' : 'How finely the page is drawn'}>Sharpness{vector ? ' of pictures' : ''}</span>
    <Seg
      label="Sharpness"
      disabled={gen.running}
      value={String(gen.settings.quality)}
      options={[{ value: '1', label: 'Draft' }, { value: '2', label: 'Standard' }, { value: '3', label: 'High' }]}
      onchange={(v) => gen.update({ quality: Number(v) as 1 | 2 | 3 }, true)}
    />
  </div>

  {#if vector}
    <div class="space-y-2 rounded-md border-2 border-ink bg-paper p-2">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-sm font-semibold">Colours</span>
        <Seg
          label="Colour mode"
          disabled={gen.running}
          value={gen.settings.colorMode}
          options={[{ value: 'rgb', label: 'RGB (screen)', title: 'Colours as they look on a screen' }, { value: 'cmyk', label: 'CMYK (print)', title: 'Ink values for a printer. Colours you set as CMYK in the Design step print exactly; others are converted' }]}
          onchange={(v) => gen.update({ colorMode: v as 'rgb' | 'cmyk' }, true)}
        />
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label class="flex items-center gap-2 text-sm" title="Small corner lines outside the page that show where to cut">
          <input type="checkbox" class="size-4" checked={gen.settings.cropMarks} disabled={gen.running} onchange={(e) => gen.update({ cropMarks: e.currentTarget.checked }, true)} />Crop marks
        </label>
        <label class="flex items-center gap-2 text-sm" title="Extra paper around the page that the background runs into, so a cut that is a little off leaves no white edge">
          Bleed
          <input type="number" min="0" max={bleedMax} step="0.5" class="h-8 w-16 rounded-md border-2 border-ink bg-white px-2 text-sm" disabled={gen.running} value={gen.settings.bleed} onchange={(e) => setBleed(e.currentTarget.value)} />
          mm
        </label>
      </div>
      {#if gen.settings.colorMode === 'cmyk'}
        <p class="text-xs text-mute">Pictures and photos are converted with a plain formula (no colour profile). Set exact CMYK values for text and shapes in the Design step.</p>
      {/if}
    </div>
  {:else}
    <label class="flex items-center gap-2 text-sm" title="The text is added to the PDF invisibly, over the picture">
      <input type="checkbox" class="size-4" checked={gen.settings.selectableText} disabled={gen.running} onchange={(e) => gen.update({ selectableText: e.currentTarget.checked }, true)} />Keep text selectable and searchable
    </label>
  {/if}

  <label class="block text-sm font-semibold">File path
    <input class="mt-1 h-8 w-full rounded-md border-2 border-ink bg-white px-2 font-mono text-xs font-normal" disabled={gen.running} value={gen.settings.pattern} placeholder={gen.pattern} spellcheck="false" onchange={(e) => gen.update({ pattern: e.currentTarget.value })} />
  </label>
  {#if changed}
    <button class="text-xs font-semibold text-mute underline underline-offset-2 hover:text-ink" disabled={gen.running} onclick={() => gen.reset()}>Back to the defaults</button>
  {/if}
</Card>
