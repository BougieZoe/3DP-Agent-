import { useMemo } from 'react';
import type { Language } from '@/lib/i18n';
import { CONTENT, translate } from '@shared/i18n/content';
import type { UnifiedAnalysis } from '@/analysis/types';
import type { Material } from '@shared/domain/material';

interface Props {
  unifiedAnalysis: UnifiedAnalysis;
  material: Material;
  language: Language;
}

const MAT_ENV: Record<string, { recyclable: boolean; co2PerKg: number }> = {
  PLA: { recyclable: true, co2PerKg: 1.8 },
  PETG: { recyclable: true, co2PerKg: 2.3 },
  ABS: { recyclable: true, co2PerKg: 3.1 },
  ASA: { recyclable: true, co2PerKg: 3.0 },
  TPU: { recyclable: false, co2PerKg: 3.5 },
  Nylon: { recyclable: false, co2PerKg: 4.2 },
  PC: { recyclable: false, co2PerKg: 3.8 },
};

export function SustainabilityCard({ unifiedAnalysis, material, language }: Props) {
  const t = (key: 'sustain.title' | 'sustain.waste' | 'sustain.energy' | 'sustain.carbon' | 'sustain.recyclable') =>
    translate(CONTENT, key, language);

  const data = useMemo(() => {
    const m = unifiedAnalysis.metrics?.result;
    const support = unifiedAnalysis.support?.result;
    const pt = unifiedAnalysis.printTime?.result;
    // Waste/carbon figures are volume-derived and meaningless on an open shell.
    if (!m || m.meshVolumeMm3 <= 0 || !m.volumeReliable) return null;

    const volCm3 = m.meshVolumeMm3 / 1000;
    const wtKg = (volCm3 * material.densityGPerCm3) / 1000;
    const supVol = support?.totalSupportVolumeMm3 ?? 0;
    // Support mass in kg (mm³ → cm³ → g → kg) so both terms share units with wtKg.
    // The old code compared support grams against part kilograms (1000× off).
    const supKg = ((supVol / 1000) * material.densityGPerCm3) / 1000;
    const waste = wtKg > 0 ? ((supKg + wtKg * 0.1) / wtKg) * 100 : 0;
    const hours = pt?.estimatedPrintTimeHours ?? 0;
    const energy = hours * 0.35;
    const env = MAT_ENV[material.name] ?? { recyclable: false, co2PerKg: 3 };
    const carbon = wtKg * env.co2PerKg + energy * 0.5;

    let score = 100 - Math.min(30, waste * 0.5) - Math.min(20, energy * 2) - Math.min(15, carbon * 3);
    if (env.recyclable) score += 10;
    score = Math.max(0, Math.min(100, Math.round(score)));

    const grade = score >= 80 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : score >= 35 ? 'D' : 'F';
    const gradeColor = { A: 'text-emerald-400', B: 'text-cyan-400', C: 'text-yellow-400', D: 'text-orange-400', F: 'text-red-400' }[grade];

    return { waste: Math.round(waste), energy: energy.toFixed(1), carbon: carbon.toFixed(1), recyclable: env.recyclable, score, grade, gradeColor };
  }, [unifiedAnalysis, material]);

  if (!data) return null;

  return (
    <div className="border border-border/50 rounded-lg bg-card/30 p-3 space-y-2">
      <div className="flex items-baseline justify-between">
        <span className="text-[9px] font-mono text-muted-foreground/50 uppercase tracking-wider">{t('sustain.title')}</span>
        <span className={`text-lg font-mono font-bold ${data.gradeColor}`}>{data.grade}</span>
      </div>

      <div className="h-1.5 bg-border/20 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${data.gradeColor.replace('text-', 'bg-')}`} style={{ width: `${data.score}%` }} />
      </div>

      <div className="flex justify-between text-[10px] font-mono text-muted-foreground/60">
        <span>{t('sustain.waste')} {data.waste}%</span>
        <span>{t('sustain.energy')} {data.energy}kWh</span>
        <span>{t('sustain.carbon')} {data.carbon}kg</span>
        <span className={data.recyclable ? 'text-emerald-400/60' : 'text-muted-foreground/30'}>
          {data.recyclable ? '♻' : '—'} {t('sustain.recyclable')}
        </span>
      </div>
    </div>
  );
}
