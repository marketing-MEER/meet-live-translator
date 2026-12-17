import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contextFor } from '../public/copilot.js';
import { Transcript } from '../public/transcript.js';

describe('Copilot context', () => {
  it('keeps calls separate across late text, rotations and reloads', () => {
    const transcript = new Transcript();
    transcript.add('others', 1, 'input', 'Old call', { runId: 1 });
    transcript.add('me', 2, 'input', 'Hello', { runId: 2 });
    transcript.add('me', 2, 'output', 'Ciao', { runId: 2 });
    transcript.add('others', 3, 'output', 'Hi', { runId: 2 });
    transcript.add('others', 4, 'interim', 'unconfirmed', { runId: 2 });
    transcript.add('others', 5, 'input', 'late', { runId: 1 });
    const check = () => assert.equal(contextFor(transcript.segments, 2, 'summary').text, 'You: Hello\nMeeting: Hi');
    check();
    transcript.load(transcript.toJSON());
    check();
    assert.equal(contextFor(transcript.segments, 0, 'notes').text, '');
    assert.equal(contextFor(transcript.segments, 3, 'notes').text, '');
  });

  it('catches up from the newest speech, even after stopping or a late update', () => {
    const segments = [0, 130000, 9000].map((updatedAt) => ({
      runId: 1, speaker: 'others', original: String(updatedAt), updatedAt,
    }));
    assert.equal(contextFor(segments, 1, 'catchup').text, 'Meeting: 130000');
    assert.match(contextFor(segments, 1, 'notes').text, /Meeting: 0/);
  });

  it('bounds the excerpt, flags partial context and keeps the most recent contributions', () => {
    const segments = ['a'.repeat(12000), 'latest'].map((original) => ({ original, runId: 1, speaker: 'me' }));
    assert.deepEqual(contextFor(segments, 1, 'reply'), { text: 'You: latest', truncated: true });
    assert.equal(contextFor(segments, 1, 'notes').truncated, false);
    segments[1].original = 'x'.repeat(200000);
    assert.equal(contextFor(segments, 1, 'summary').text.length, 96000);
  });
});
