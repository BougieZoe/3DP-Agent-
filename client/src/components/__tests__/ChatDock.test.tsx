// @vitest-environment happy-dom
/**
 * The dock is the app's only floating entry point, so its state machine is
 * worth pinning: edge → expanded → open → edge, plus the rule that a drag must
 * never be mistaken for a click.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatDock } from '@/components/ChatDock';

// Keep the test about the dock, not about three.js or the ASR stack.
vi.mock('@/components/PhotoToCadPanel', () => ({
  PhotoToCadPanel: () => <div data-testid="photo-panel" />,
}));

vi.mock('@/components/VoiceControl', () => ({
  VoiceControl: () => <div data-testid="voice-composer" />,
}));

vi.mock('@/lib/features', () => ({
  useFeatureState: () => ({
    serverTier: 'off',
    effectiveTier: 'off',
    optIn: false,
    setOptIn: () => {},
  }),
}));

const trigger = () => screen.getByRole('button', { name: /chat ai/i });
const container = () => trigger().closest('div[data-dock-mode]') as HTMLElement;

describe('ChatDock', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('starts parked at the edge and cycles edge → expanded → open → edge', async () => {
    render(<ChatDock language="en" />);

    expect(container().dataset.dockMode).toBe('edge');
    expect(screen.queryByTestId('voice-composer')).toBeNull();

    fireEvent.click(trigger());
    expect(container().dataset.dockMode).toBe('expanded');
    // Still no panel: expanded is only the peek state.
    expect(screen.queryByTestId('voice-composer')).toBeNull();

    fireEvent.click(trigger());
    expect(container().dataset.dockMode).toBe('open');
    expect(await screen.findByTestId('voice-composer')).toBeTruthy();

    fireEvent.click(trigger());
    expect(container().dataset.dockMode).toBe('edge');
    await waitFor(() => expect(screen.queryByTestId('voice-composer')).toBeNull());
  });

  it('exposes voice inside the panel instead of a second floating widget', async () => {
    render(<ChatDock language="en" />);

    fireEvent.click(trigger());
    fireEvent.click(trigger());

    const panel = await screen.findByRole('dialog');
    expect(panel.contains(await screen.findByTestId('voice-composer'))).toBe(true);
    // One floating control only: nothing else in the document is fixed-positioned.
    expect(document.querySelectorAll('div[data-dock-mode]')).toHaveLength(1);
  });

  it('does not open when the gesture was a drag', () => {
    render(<ChatDock language="en" />);

    const handle = trigger();
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 540, clientY: 520 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 540, clientY: 520 });
    fireEvent.click(handle);

    expect(container().dataset.dockMode).toBe('edge');
  });

  it('treats a small pointer nudge as a click', () => {
    render(<ChatDock language="en" />);

    const handle = trigger();
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 500, clientY: 500 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 502, clientY: 501 });
    fireEvent.click(handle);

    expect(container().dataset.dockMode).toBe('expanded');
  });

  it('picks up a stored edge and y on mount', () => {
    window.localStorage.setItem('3dp.chatdock.position', JSON.stringify({ edge: 'left', y: 240 }));
    render(<ChatDock language="en" />);

    expect(container().dataset.dockEdge).toBe('left');
    expect(container().style.transform).toContain('240px');
  });
  it('snaps to the nearer edge and stores only {edge, y} after a drag', () => {
    render(<ChatDock language="en" />);

    const handle = trigger();
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 500, clientY: 400 });
    // Drag well past the midline of the 1024px test viewport.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 200, clientY: 430 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: -200, clientY: 430 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: -200, clientY: 430 });

    expect(container().dataset.dockEdge).toBe('left');
    const stored = JSON.parse(window.localStorage.getItem('3dp.chatdock.position') ?? '{}');
    expect(Object.keys(stored).sort()).toEqual(['edge', 'y']);
    expect(stored.edge).toBe('left');
    expect(typeof stored.y).toBe('number');
  });
});
