import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QuotaDetails } from '../src/dashboard/SettingsModal.js';

describe('QuotaDetails', () => {
  it('displays actual quota values, including zero and unlimited', () => {
    const markup = renderToStaticMarkup(<QuotaDetails quotas={{
      tierName: 'Research',
      totalStorageMb: 512,
      maxFileSizeMb: 25,
      maxActiveProjects: 0,
      versionRetentionDays: -1,
      maxConcurrentEditors: 3,
      rateLimitRpm: 120,
    }} />);

    expect(markup).toContain('Research');
    expect(markup).toContain('512 MB');
    expect(markup).toContain('0 documents');
    expect(markup).toContain('Unlimited');
    expect(markup).toContain('120 req / min');
  });

  it('reports unavailable quota data instead of inventing limits', () => {
    const markup = renderToStaticMarkup(<QuotaDetails quotas={null} />);
    expect(markup).toContain('Quota information is unavailable.');
    expect(markup).not.toContain('Power User');
  });
});
