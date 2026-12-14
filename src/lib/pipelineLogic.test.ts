import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHEET_HEADERS,
  assignYoutubeProjectForSheetRows,
  auditSheetRowReadiness,
  buildGeminiTaskPrompt,
  buildIstPublishIso,
  computeSheetQuotaSummary,
  extractGoogleDriveFileId,
  extractSpreadsheetId,
  mapYoutubeApiStatusToSheetStatus,
  parseSheetValuesToRows,
  resolveVideoPreviewTarget,
  rowToSheetValues,
  toDirectPreviewImageUrl,
  validateSheetRowInput,
} from './sheetSchema';

describe('Google Sheets Schema & Parsing', () => {
  it('extracts spreadsheet ID from full Google Sheets URL and raw ID', () => {
    assert.equal(
      extractSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/edit#gid=0'),
      '1AbCdEfGhIjKlMnOpQrStUvWxYz123456'
    );
    assert.equal(
      extractSpreadsheetId('1AbCdEfGhIjKlMnOpQrStUvWxYz123456'),
      '1AbCdEfGhIjKlMnOpQrStUvWxYz123456'
    );
    assert.equal(extractSpreadsheetId('not-a-valid-id'), null);
  });

  it('extracts Google Drive file IDs and generates safe thumbnail preview URLs', () => {
    const driveShare = 'https://drive.google.com/file/d/1XyZ987654321AbCdEf/view?usp=sharing';
    assert.equal(extractGoogleDriveFileId(driveShare), '1XyZ987654321AbCdEf');
    assert.equal(
      toDirectPreviewImageUrl(driveShare),
      'https://drive.google.com/thumbnail?id=1XyZ987654321AbCdEf&sz=w640'
    );
    assert.equal(toDirectPreviewImageUrl('javascript:alert(1)'), null);
    assert.equal(
      toDirectPreviewImageUrl('https://cdn.example.com/thumb.png'),
      'https://cdn.example.com/thumb.png'
    );
  });

  it('parses Google Sheet header + data rows accurately and skips blank rows', () => {
    const values = [
      [...SHEET_HEADERS],
      [
        'VID-001',
        '2026-12-14',
        'Short',
        'Test Real Video #Shorts',
        'Real description',
        'hindi,shorts',
        'https://drive.google.com/file/d/1VideoId123456789/view',
        'https://drive.google.com/file/d/1ThumbId123456789/view',
        '09:00',
        'Ready',
        '',
        '',
      ],
      ['', '', '', '', '', '', '', '', '', '', '', ''],
      [
        'VID-002',
        '2026-12-14',
        'Full',
        'Full Episode Compilation',
        '00:00 Intro',
        'hindi,full',
        'https://example.com/full.mp4',
        'https://example.com/thumb.jpg',
        '20:00',
        'Scheduled',
        'dQw4w9WgXcQ',
        '',
      ],
    ];

    const parsed = parseSheetValuesToRows(values);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].rowIndex, 2);
    assert.equal(parsed[0].format, 'Short');
    assert.equal(parsed[0].status, 'Ready');
    assert.equal(parsed[1].rowIndex, 4);
    assert.equal(parsed[1].format, 'Full');
    assert.equal(parsed[1].youtubeVideoId, 'dQw4w9WgXcQ');

    const roundTrip = rowToSheetValues(parsed[0]);
    assert.equal(roundTrip.length, 12);
    assert.equal(roundTrip[0], 'VID-001');
  });

  it('routes first 6 daily sheet rows to Project 1 and remaining to Project 2 under 10k quota', () => {
    const rows = Array.from({ length: 11 }, (_, idx) => ({
      rowIndex: idx + 2,
      rowId: `VID-${idx + 1}`,
      dateIst: '2026-12-14',
      format: (idx === 10 ? 'Full' : 'Short') as 'Short' | 'Full',
      title: `Video ${idx + 1}`,
      description: '',
      tags: '',
      videoUrl: 'https://example.com/v.mp4',
      thumbnailUrl: idx === 10 ? 'https://example.com/t.png' : '',
      scheduledTimeIst: '09:00',
      status: (idx < 6 ? 'Scheduled' : 'Ready') as 'Scheduled' | 'Ready',
      youtubeVideoId: idx < 6 ? 'aBcDeFgHiJk' : '',
      notes: '',
    }));

    const projectMap = assignYoutubeProjectForSheetRows(rows);
    assert.equal(projectMap.get(2), 1);
    assert.equal(projectMap.get(7), 1);
    assert.equal(projectMap.get(8), 2);
    assert.equal(projectMap.get(12), 2);

    const quota = computeSheetQuotaSummary(rows, '2026-12-14');
    assert.equal(quota.project1Planned, 9600);
    assert.equal(quota.project1Used, 9600);
    assert.equal(quota.project2Planned, 8050);
    assert.equal(quota.project2Used, 0);
    assert.ok(quota.project1Planned <= quota.project1Limit);
    assert.ok(quota.project2Planned <= quota.project2Limit);
  });

  it('returns zero quota when sheet has zero rows', () => {
    const quota = computeSheetQuotaSummary([]);
    assert.equal(quota.project1Used, 0);
    assert.equal(quota.project1Planned, 0);
    assert.equal(quota.project2Used, 0);
    assert.equal(quota.project2Planned, 0);
  });

  it('maps YouTube Data API v3 statuses and validates row inputs', () => {
    assert.equal(mapYoutubeApiStatusToSheetStatus({ privacyStatus: 'public' }), 'Published');
    assert.equal(
      mapYoutubeApiStatusToSheetStatus({ privacyStatus: 'private', publishAt: '2026-12-14T09:00:00+05:30' }),
      'Scheduled'
    );
    assert.equal(mapYoutubeApiStatusToSheetStatus({ uploadStatus: 'rejected' }), 'Failed');
    assert.equal(buildIstPublishIso('2026-12-14', '20:00'), '2026-12-14T20:00:00+05:30');

    assert.ok(
      validateSheetRowInput({
        rowId: 'VID-1',
        dateIst: '2026-12-14',
        format: 'Short',
        title: 'Hi',
        description: '',
        tags: '',
        videoUrl: '',
        thumbnailUrl: '',
        scheduledTimeIst: '09:00',
        status: 'Ready',
        youtubeVideoId: '',
        notes: '',
      }) !== null
    );
  });

  it('generates customized Gemini Scheduled Task prompt with exact headers', () => {
    const prompt = buildGeminiTaskPrompt({
      sheetTitle: 'My Daily Videos',
      sheetUrl: 'https://docs.google.com/spreadsheets/d/abc/edit',
      tabName: 'VideoQueue',
      defaultSlots: ['09:00', '10:00', '20:00'],
      channelNiche: 'Mystery Stories',
      language: 'Hindi',
      dailyShorts: 2,
      dailyFull: 1,
    });
    assert.ok(prompt.includes('My Daily Videos'));
    assert.ok(prompt.includes('VideoQueue'));
    assert.ok(prompt.includes('Video URL / Drive Link'));
    assert.ok(prompt.includes('Thumbnail URL / Drive Link'));

    const urlOnlyPrompt = buildGeminiTaskPrompt({
      sheetTitle: '',
      sheetUrl: 'https://docs.google.com/spreadsheets/d/1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE/edit',
      tabName: 'VideoQueue',
      defaultSlots: ['09:00', '20:00'],
      channelNiche: 'Suspense',
      language: 'Hindi',
      dailyShorts: 1,
      dailyFull: 1,
    });
    assert.ok(urlOnlyPrompt.includes('1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE'));
  });

  it('extracts and pre-configures the user master Google Sheet ID cleanly', async () => {
    const userUrl =
      'https://docs.google.com/spreadsheets/d/1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE/edit?gid=0#gid=0';
    assert.equal(
      extractSpreadsheetId(userUrl),
      '1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE'
    );
    const {
      createEmptyAutomationState,
      DEFAULT_GITHUB_OWNER,
      DEFAULT_GITHUB_REPO,
      DEFAULT_SPREADSHEET_ID,
    } = await import('./initialState');
    const state = createEmptyAutomationState();
    assert.equal(state.settings.spreadsheet_id, DEFAULT_SPREADSHEET_ID);
    assert.equal(DEFAULT_SPREADSHEET_ID, '1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE');
    assert.equal(state.settings.github_owner, DEFAULT_GITHUB_OWNER);
    assert.equal(state.settings.github_repo, DEFAULT_GITHUB_REPO);
  });

  it('resolves video preview targets and audits missing vs ready video links', () => {
    const drivePreview = resolveVideoPreviewTarget(
      'https://drive.google.com/file/d/1XyZ987654321AbCdEf/view?usp=sharing'
    );
    assert.equal(drivePreview.kind, 'drive-embed');
    assert.equal(
      drivePreview.src,
      'https://drive.google.com/file/d/1XyZ987654321AbCdEf/preview'
    );

    const mp4Preview = resolveVideoPreviewTarget('https://cdn.example.com/short1.mp4');
    assert.equal(mp4Preview.kind, 'direct-video');
    assert.equal(mp4Preview.src, 'https://cdn.example.com/short1.mp4');

    const badAudit = auditSheetRowReadiness({
      rowIndex: 2,
      rowId: 'VID-01',
      dateIst: '2026-12-14',
      format: 'Short',
      title: 'Flat 704 Part 1 #Shorts',
      description: 'Desc',
      tags: 'hindi',
      videoUrl: '',
      thumbnailUrl: '',
      scheduledTimeIst: '09:00',
      status: 'Ready',
      youtubeVideoId: '',
      notes: '',
    });
    assert.equal(badAudit.isUploadReady, false);
    assert.equal(badAudit.hasValidVideoUrl, false);

    const okAudit = auditSheetRowReadiness({
      rowIndex: 3,
      rowId: 'VID-02',
      dateIst: '2026-12-14',
      format: 'Short',
      title: 'Flat 704 Part 2 #Shorts',
      description: 'Desc',
      tags: 'hindi',
      videoUrl: 'https://drive.google.com/file/d/1XyZ987654321AbCdEf/view',
      thumbnailUrl: 'https://cdn.example.com/thumb.png',
      scheduledTimeIst: '10:00',
      status: 'Ready',
      youtubeVideoId: '',
      notes: '',
    });
    assert.equal(okAudit.isUploadReady, true);
    assert.equal(okAudit.hasThumbnailUrl, true);
  });
});
