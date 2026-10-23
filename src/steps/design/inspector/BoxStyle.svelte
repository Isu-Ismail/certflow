<script lang="ts">
  import type { Cmyk } from '$lib/render/cmyk';
  import { visual } from '../visual/visual.svelte';
  import ColorField from './ColorField.svelte';

  const st = $derived(visual.styleOf());
  const field = 'h-8 w-full rounded-md border-2 border-ink bg-white px-2 text-sm';
  const cap = 'mb-1 block font-mono text-[11px] font-bold tracking-wider text-mute uppercase';
  const num = (e: Event) => Number((e.currentTarget as HTMLInputElement).value);
  const css = (prop: string, value: string, label: string) => visual.setStyle(prop, value, label);
  const pick = (hex: string, cmyk: Cmyk | null, apply: (hex: string) => void) => { if (cmyk) visual.registerCmyk(hex, cmyk); apply(hex); };
  const colour = (v: string) => (v.startsWith('#') ? v : '#ffffff');
</script>

{#if st}
  <div class="space-y-3 px-1">
    <div>
      <label class={cap} for="fill">Fill</label>
      <div class="flex items-start gap-1">
        <div class="min-w-0 flex-1"><ColorField id="fill" value={colour(st.background)} onchange={(hex, cmyk) => pick(hex, cmyk, (h) => css('background', h, 'Change fill'))} /></div>
        <button class="h-8 rounded-md border-2 border-ink px-1.5 text-xs font-semibold hover:bg-step-soft" title="No fill" onclick={() => css('background', 'transparent', 'Remove fill')}>None</button>
      </div>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <div>
        <label class={cap} for="opacity">Opacity %</label>
        <input id="opacity" type="number" min="0" max="100" class={field} value={Math.round(st.opacity * 100)} onchange={(e) => css('opacity', String(Math.min(100, Math.max(0, num(e))) / 100), 'Change opacity')} />
      </div>
      <div>
        <label class={cap} for="border-w">Border</label>
        <input id="border-w" type="number" min="0" class={field} value={Math.round(st.borderWidth)} onchange={(e) => css('border', `${num(e)}px solid ${st.borderColor === 'transparent' ? '#121212' : st.borderColor}`, 'Change border')} />
      </div>
      <div>
        <label class={cap} for="radius">Radius</label>
        <input id="radius" type="number" min="0" class={field} value={Math.round(st.radius)} onchange={(e) => css('border-radius', `${num(e)}px`, 'Change corner radius')} />
      </div>
    </div>

    <div>
      <label class={cap} for="border-c">Border colour</label>
      <ColorField id="border-c" value={colour(st.borderColor)} onchange={(hex, cmyk) => pick(hex, cmyk, (h) => css('border', `${Math.max(1, st.borderWidth)}px solid ${h}`, 'Change border colour'))} />
    </div>
  </div>
{/if}
