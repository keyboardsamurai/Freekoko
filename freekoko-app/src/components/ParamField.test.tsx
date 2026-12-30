import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useVoiceParams } from '../hooks/useVoices';
import { fullCatalog, kartoffel, kokoro } from '../lib/voiceCatalog.fixture';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { ParamFields } from './ParamField';

const other = { ...kartoffel, id: 'other' };

function Fields({ voice }: { voice: string }) {
  return <ParamFields {...useVoiceParams(voice)} />;
}

beforeEach(() => {
  useCatalogStore.setState({
    catalog: { ...fullCatalog, models: [kokoro, kartoffel, other] },
    live: true,
  });
  useVoiceStore.setState(useVoiceStore.getInitialState());
});
afterEach(cleanup);

const emotion = () => screen.getByRole('combobox', { name: 'Emotion' });
const strength = () => screen.getByRole('slider', { name: 'Emotion strength' });

describe('ParamFields', () => {
  it('shows a field per parameter, none for Kokoro', () => {
    const { rerender, container } = render(<Fields voice="kartoffel-nano:m10" />);
    expect([...emotion().querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Neutral',
      'Angry',
      'Happy',
      'Sad',
    ]);
    expect(emotion()).toHaveValue('neutral');
    expect(strength()).toHaveValue('1');
    expect(strength()).toHaveAttribute('step', '0.05');
    rerender(<Fields voice="kokoro:af_heart" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('resets a number to its default', () => {
    render(<Fields voice="kartoffel-nano:m10" />);
    expect(screen.queryByTitle('Reset to 1.00')).toBeNull();
    fireEvent.change(strength(), { target: { value: '0.35' } });
    expect(screen.getByText('0.35')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Reset to 1.00'));
    expect(strength()).toHaveValue('1');
    expect(strength()).toHaveFocus();
  });

  it('keeps the focus but no change while locked', () => {
    const onChange = vi.fn();
    const props = { model: kartoffel, params: { emotion: 'sad', strength: 0.5 }, onChange };
    const { rerender } = render(<ParamFields {...props} />);
    emotion().focus();
    rerender(<ParamFields {...props} disabled />);
    expect(emotion()).toHaveFocus();
    expect(emotion()).toBeEnabled();
    expect(emotion()).toHaveAttribute('aria-disabled', 'true');
    expect(fireEvent.mouseDown(emotion())).toBe(false); // the menu stays closed
    expect(fireEvent.keyDown(emotion(), { key: 'ArrowDown' })).toBe(false);
    expect(fireEvent.keyDown(emotion(), { key: 'Escape' })).toBe(true); // stops the work
    fireEvent.change(emotion(), { target: { value: 'angry' } });
    fireEvent.change(strength(), { target: { value: '0.8' } });
    fireEvent.click(screen.getByTitle('Reset to 1.00'));
    expect(onChange).not.toHaveBeenCalled();
    expect(strength()).toHaveValue('0.5');
  });

  it('keeps values per model', () => {
    const { rerender } = render(<Fields voice="kartoffel-nano:m10" />);
    fireEvent.change(emotion(), { target: { value: 'sad' } });
    rerender(<Fields voice="other:m10" />);
    expect(emotion()).toHaveValue('neutral');
    rerender(<Fields voice="kartoffel-nano:f01" />);
    expect(emotion()).toHaveValue('sad');
    expect(useVoiceStore.getState().params).toEqual({ 'kartoffel-nano': { emotion: 'sad' } });
  });
});
