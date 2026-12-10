// @vitest-environment happy-dom
/// <reference types="vitest/globals" />
import { beforeEach, describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PrintSettingsPanel } from '@/components/PrintSettingsPanel';
import {
  applySlicedFileSettings,
  readPrintSettingsDraft,
  writePrintSettingsDraft,
} from '@/lib/printSettingsPrefs';
import type { SlicedFilePrintSettings } from '@/analysis/slicedFileParams';

/**
 * The provenance label is the only thing telling the user that a number came out
 * of their own G-code rather than out of their head — and it must disappear the
 * moment they type over that number, or the panel would misattribute a hand-made
 * threshold to a file the user has since overruled.
 */
const PARSED: SlicedFilePrintSettings = {
  nozzleDiameterMm: 0.6,
  lineWidthMm: 0.62,
  layerHeightMM: 0.28,
  infillPercent: 25,
  source: 'gcode',
  sourceDetail: 'parsed from Cura G-code (test)',
};

function renderPanel(language: 'en' | 'zh' = 'en') {
  return render(
    <PrintSettingsPanel
      draft={readPrintSettingsDraft()}
      onChange={() => {}}
      onCommit={() => {}}
      onReset={() => {}}
      effectiveThinWallMm={1.24}
      standardThinWallMm={0.8}
      language={language}
    />,
  );
}

describe('PrintSettingsPanel sliced-file label', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('labels file-fed values with the file name', () => {
    applySlicedFileSettings(PARSED, 'benchy.gcode');
    renderPanel('en');

    // Three of the four fields are on screen; all three came from the file.
    expect(screen.getAllByText('from benchy.gcode')).toHaveLength(3);
  });

  it('renders the label in the UI language, not in English', () => {
    applySlicedFileSettings(PARSED, 'benchy.gcode');
    renderPanel('zh');

    expect(screen.getAllByText('来自 benchy.gcode')).toHaveLength(3);
    expect(screen.queryByText('from benchy.gcode')).toBeNull();
  });

  it('drops the label for the field the user edited, keeping the others', () => {
    applySlicedFileSettings(PARSED, 'benchy.gcode');
    writePrintSettingsDraft({ ...readPrintSettingsDraft(), lineWidthMm: 0.5 });
    renderPanel('en');

    expect(screen.getAllByText('from benchy.gcode')).toHaveLength(2);
  });

  it('shows no label when nothing came from a file', () => {
    renderPanel('en');

    expect(screen.queryByText(/from benchy\.gcode/)).toBeNull();
  });
});
