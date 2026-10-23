<script lang="ts">
  // A colour picker with its CMYK ink values underneath. The picker sets the screen colour (RGB, which the page and the
  // preview use). The four numbers are the ink mix the printer gets in a CMYK PDF: typing them also sets the screen colour
  // to match, and the design remembers that this exact colour has these exact inks (see lib/render/cmyk.ts).
  import { cmykFor, cmykToRgb, hexToRgb, toHex, type Cmyk } from '$lib/render/cmyk';
  import { visual } from '../visual/visual.svelte';

  interface Props {
    id: string;
    /** the colour now, as #rrggbb (anything else shows as white) */
    value: string;
    /** called with the new screen colour, and the ink values when the user typed them (else null) */
    onchange: (hex: string, cmyk: Cmyk | null) => void;
  }
  let { id, value, onchange }: Props = $props();

  const hex = $derived(hexToRgb(value) ? value.toLowerCase() : '#ffffff');
  const inks = $derived(cmykFor(visual.cmykTable(), hex));
  const names = ['C', 'M', 'Y', 'K'] as const;
  const titles = ['Cyan', 'Magenta', 'Yellow', 'Black'];

  function type(i: number, raw: string) {
    const next = [...(inks?.value ?? [0, 0, 0, 0])] as Cmyk;
    next[i] = Math.min(100, Math.max(0, Number(raw) || 0));
    onchange(toHex(...cmykToRgb(next)), next);
  }
</script>

<div class="space-y-1">
  <input {id} type="color" class="h-8 w-full rounded-md border-2 border-ink bg-white p-0.5" value={hex} onchange={(e) => onchange(e.currentTarget.value, null)} />
  <div class="grid grid-cols-4 gap-1" role="group" aria-label="CMYK ink values in percent">
    {#each names as n, i (n)}
      <label class="block text-center font-mono text-[10px] font-bold text-mute" title="{titles[i]} %{inks?.exact ? '' : ' (converted from the screen colour: type a value to set it exactly)'}">
        {n}
        <input
          type="number" min="0" max="100" step="1"
          class="h-7 w-full rounded-md border-[1.5px] border-ink bg-white px-1 text-center text-xs {inks?.exact ? 'font-bold text-ink' : 'font-normal text-mute'}"
          value={Math.round(inks?.value[i] ?? 0)}
          onchange={(e) => type(i, e.currentTarget.value)}
        />
      </label>
    {/each}
  </div>
</div>
