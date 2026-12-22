import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Code,
  DynamicTable,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  useProductContext
} from '@forge/react';
import { invoke } from '@forge/bridge';

function coverageAppearance(status) {
  switch (status) {
    case 'covered':
      return { appearance: 'success', label: 'Covered' };
    case 'suggested':
      return { appearance: 'moved', label: 'Suggested (Weak)' };
    case 'gap':
      return { appearance: 'removed', label: 'Gap' };
    case 'status_mismatch':
      return { appearance: 'removed', label: 'Status Mismatch' };
    case 'out_of_scope':
      return { appearance: 'default', label: 'Out of Scope' };
    default:
      return { appearance: 'default', label: status || 'Unknown' };
  }
}

function scopeAppearance(scopeStatus) {
  if (scopeStatus === 'in_scope') return { appearance: 'inprogress', label: 'In Scope' };
  if (scopeStatus === 'deprecated') return { appearance: 'removed', label: 'Deprecated' };
  return { appearance: 'default', label: 'Out of Scope' };
}

function healthAppearance(score) {
  if (score >= 80) return 'success';
  if (score >= 55) return 'moved';
  return 'removed';
}

function severityAppearance(severity) {
  if (severity === 'high') return 'removed';
  if (severity === 'medium') return 'moved';
  return 'default';
}

const App = () => {
  const context = useProductContext();
  const pageId = context?.extension?.content?.id ? String(context.extension.content.id) : null;

  // Uncontrolled input refs avoid Forge UI Kit native per-keystroke re-render focus loss.
  const epicInputRef = useRef('');
  const redlineInputRef = useRef({ rationale: '', proposedText: '' });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [pendingRedlines, setPendingRedlines] = useState([]);
  const [pendingRedlinesMeta, setPendingRedlinesMeta] = useState(null);

  // Inline preview/confirm state rendered directly on the active drift card
  const [ticketDraft, setTicketDraft] = useState(null);
  const [ticketMeta, setTicketMeta] = useState(null);
  const [redlineForm, setRedlineForm] = useState(null);
  const [redlinePreview, setRedlinePreview] = useState(null);
  const [seedPreview, setSeedPreview] = useState(null);
  const [seedResult, setSeedResult] = useState(null);
  const [busyKey, setBusyKey] = useState(null);

  const loadState = useCallback(async (overrideEpic = epicInputRef.current, { preserveNotice = false } = {}) => {
    if (!pageId) return;
    setLoading(true);
    setError(null);
    if (!preserveNotice) setNotice(null);
    // Clear any stale inline drafts on Re-scan
    setTicketDraft(null);
    setTicketMeta(null);
    setRedlineForm(null);
    setRedlinePreview(null);
    try {
      const res = await invoke('getPanelState', {
        pageId,
        epicKey: String(overrideEpic ?? '').trim() || undefined
      });
      setAnalysis(res?.analysis ?? null);
      setPendingRedlines(Array.isArray(res?.pendingRedlines) ? res.pendingRedlines : []);
      setPendingRedlinesMeta(res?.pendingRedlinesMeta ?? null);
    } catch (err) {
      if (!preserveNotice) {
        setError(err?.message || 'Failed to analyze Confluence page.');
      }
    } finally {
      setLoading(false);
    }
  }, [pageId]);

  useEffect(() => {
    if (pageId) {
      loadState('');
    }
  }, [pageId, loadState]);

  const handleDraftTicket = async (drift) => {
    const epicKey = String(epicInputRef.current || '').trim() || analysis?.epic?.key || '';
    const projectKey = epicKey ? epicKey.split('-')[0] : '';
    setBusyKey(`draft-ticket-${drift.id}`);
    setError(null);
    setNotice(null);
    setRedlineForm(null);
    setRedlinePreview(null);
    try {
      const preview = await invoke('previewTicket', {
        pageId,
        requirementId: drift.requirementId,
        epicKey: epicKey || undefined,
        projectKey: projectKey || undefined,
        issueType: 'Story'
      });
      setTicketDraft(preview);
      setTicketMeta({
        driftId: drift.id,
        requirementId: drift.requirementId,
        epicKey: epicKey || undefined,
        projectKey: projectKey || preview?.jiraIssuePayload?.fields?.project?.key,
        issueType: 'Story'
      });
    } catch (err) {
      setError(err?.message || 'Could not draft Jira ticket. Enter an Epic key above if no project was inferred.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmTicket = async () => {
    if (!ticketDraft || !ticketMeta) return;
    setBusyKey('confirm-ticket');
    setError(null);
    try {
      const created = await invoke('confirmTicket', {
        pageId,
        requirementId: ticketMeta.requirementId,
        epicKey: ticketMeta.epicKey,
        projectKey: ticketMeta.projectKey,
        issueType: ticketMeta.issueType,
        draftId: ticketDraft.draftId,
        confirmNonce: ticketDraft.confirmNonce
      });
      setTicketDraft(null);
      setTicketMeta(null);
      setNotice(`Created ${created.issueKey} (${created.summary}) and linked it back to ${created.requirementId}.`);
      await loadState(epicInputRef.current, { preserveNotice: true });
    } catch (err) {
      setError(err?.message || 'Failed to create Jira ticket.');
    } finally {
      setBusyKey(null);
    }
  };

  const openRedlineComposer = (drift) => {
    const defaultRationale = drift.summary || '';
    const defaultProposed = drift.proposedWording || drift.summary || '';
    redlineInputRef.current = {
      rationale: defaultRationale,
      proposedText: defaultProposed
    };
    setTicketDraft(null);
    setTicketMeta(null);
    setRedlinePreview(null);
    setRedlineForm({
      driftId: drift.id,
      requirementId: drift.requirementId || '',
      issueKey: drift.issueKey || '',
      commentId: drift.commentId || '',
      citationUrl: drift.commentUrl || '',
      defaultRationale,
      defaultProposed
    });
  };

  const handlePreviewRedline = async () => {
    if (!redlineForm) return;
    const rationale = String(redlineInputRef.current.rationale || '').trim();
    const proposedText = String(redlineInputRef.current.proposedText || '').trim();
    setBusyKey('preview-redline');
    setError(null);
    setNotice(null);
    try {
      const preview = await invoke('previewRedline', {
        pageId,
        requirementId: redlineForm.requirementId || undefined,
        issueKey: redlineForm.issueKey || undefined,
        commentId: redlineForm.commentId || undefined,
        citationUrl: redlineForm.citationUrl || undefined,
        rationale,
        proposedText
      });
      setRedlinePreview({ ...preview, rationale, proposedText });
    } catch (err) {
      setError(err?.message || 'Failed to preview redline suggestion.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmRedline = async () => {
    if (!redlineForm || !redlinePreview) return;
    setBusyKey('confirm-redline');
    setError(null);
    try {
      const posted = await invoke('confirmRedline', {
        pageId,
        requirementId: redlineForm.requirementId || undefined,
        issueKey: redlineForm.issueKey || undefined,
        commentId: redlineForm.commentId || undefined,
        citationUrl: redlineForm.citationUrl || undefined,
        rationale: redlinePreview.rationale,
        proposedText: redlinePreview.proposedText,
        draftId: redlinePreview.draftId,
        confirmNonce: redlinePreview.confirmNonce
      });
      setRedlinePreview(null);
      setRedlineForm(null);
      setNotice(`Posted suggested redline comment (${posted.suggestionId}). Open Pending Redlines to review & approve in 1 click.`);

      // Optimistically add the new pending redline immediately (zero full Jira re-scan delay/timeout)
      if (posted?.pendingRedline) {
        setPendingRedlines((prev) => [
          posted.pendingRedline,
          ...prev.filter((r) => r.suggestionId !== posted.pendingRedline.suggestionId)
        ]);
      } else {
        // Fast KVS-only refresh fallback
        try {
          const refreshed = await invoke('getPendingRedlines', {
            pageId,
            currentPageVersion: analysis?.spec?.version ?? null
          });
          if (Array.isArray(refreshed?.pendingRedlines)) {
            setPendingRedlines(refreshed.pendingRedlines);
            setPendingRedlinesMeta(refreshed.pendingRedlinesMeta ?? null);
          }
        } catch {
          // Non-fatal: comment already posted
        }
      }
    } catch (err) {
      setError(err?.message || 'Failed to post redline footer comment.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveRedline = async (rec) => {
    setBusyKey(`approve-${rec.suggestionId}`);
    setError(null);
    setNotice(null);
    try {
      const approved = await invoke('approveRedline', {
        suggestionId: rec.suggestionId,
        approvalNonce: rec.approvalNonce
      });
      const nextVersion = approved?.appliedVersion ?? ((analysis?.spec?.version ?? 1) + 1);
      setNotice(`Applied approved redline ${approved.requirementId} to Confluence page (version ${nextVersion}). Refresh the page to see the updated callout.`);

      // Update local state immediately so badge, version, and stale flags reflect the new version without risking an invoke timeout
      setAnalysis((prev) => (prev ? {
        ...prev,
        spec: { ...prev.spec, version: nextVersion }
      } : prev));
      setPendingRedlines((prev) => prev.map((item) => {
        if (item.suggestionId === rec.suggestionId) {
          return { ...item, status: 'approved', appliedVersion: nextVersion, isStale: false };
        }
        if (
          item.status === 'pending_approval' &&
          item.basePageVersion !== null &&
          item.basePageVersion !== undefined &&
          Number(item.basePageVersion) !== Number(nextVersion)
        ) {
          return { ...item, isStale: true };
        }
        return item;
      }));
    } catch (err) {
      setError(err?.message || 'Failed to apply approved redline.');
    } finally {
      setBusyKey(null);
    }
  };

  const handlePreviewSeed = async () => {
    setBusyKey('preview-seed');
    setError(null);
    setSeedResult(null);
    try {
      const preview = await invoke('previewSeed', {});
      setSeedPreview(preview);
    } catch (err) {
      setError(err?.message || 'Failed to preview empty-site demo seed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmSeed = async () => {
    if (!seedPreview) return;
    setBusyKey('confirm-seed');
    setError(null);
    try {
      const seeded = await invoke('confirmSeed', {
        spaceId: seedPreview.spaceId,
        projectKey: seedPreview.projectKey,
        draftId: seedPreview.draftId,
        confirmNonce: seedPreview.confirmNonce
      });
      setSeedPreview(null);
      setSeedResult(seeded);
      setNotice(`Seeded sample PRD (${seeded.pageId}) and Epic ${seeded.epicKey} with ${seeded.issuesCreated.length} issues.`);
    } catch (err) {
      setError(err?.message || 'Failed to seed sample demo scenario.');
    } finally {
      setBusyKey(null);
    }
  };

  const summary = analysis?.summary;
  const rows = analysis?.matrix?.rows ?? [];
  const unmappedIssues = analysis?.matrix?.unmappedIssues ?? [];
  const drifts = analysis?.drifts ?? [];
  const pendingCount = pendingRedlines.filter((r) => r.status === 'pending_approval').length;

  const matrixHead = {
    cells: [
      { key: 'id', content: 'Req ID' },
      { key: 'section', content: 'Section' },
      { key: 'requirement', content: 'Requirement' },
      { key: 'scope', content: 'Scope' },
      { key: 'coverage', content: 'Coverage' },
      { key: 'issues', content: 'Mapped Jira Issues' }
    ]
  };

  const matrixTableRows = rows.map((row) => {
    const scopeBadge = scopeAppearance(row.scopeStatus);
    const covBadge = coverageAppearance(row.coverageStatus);
    return {
      key: row.requirementId,
      cells: [
        { key: 'id', content: <Code>{row.requirementId}</Code> },
        { key: 'section', content: <Text>{row.sectionPath?.join(' > ') || 'Spec'}</Text> },
        { key: 'requirement', content: <Text>{row.requirementTitle}</Text> },
        {
          key: 'scope',
          content: <Lozenge appearance={scopeBadge.appearance}>{scopeBadge.label}</Lozenge>
        },
        {
          key: 'coverage',
          content: <Lozenge appearance={covBadge.appearance}>{covBadge.label}</Lozenge>
        },
        {
          key: 'issues',
          content: row.cells.length === 0 ? (
            <Text>—</Text>
          ) : (
            <Stack space="space.050">
              {row.cells.map((cell) => (
                <Inline key={`${row.requirementId}-${cell.issueKey}`} space="space.075" alignBlock="center">
                  <Code>{cell.issueKey}</Code>
                  <Lozenge appearance={cell.isDropped ? 'removed' : cell.strength === 'verified' ? 'success' : 'moved'}>
                    {cell.issueStatus} ({cell.strength})
                  </Lozenge>
                </Inline>
              ))}
            </Stack>
          )
        }
      ]
    };
  });

  return (
    <Box padding="space.200">
      <Stack space="space.200">
        <Inline spread="space-between" alignBlock="center">
          <Stack space="space.050">
            <Heading as="h2">SpecTally — Requirements Traceability & Reconciler</Heading>
            <Text>
              Deterministic requirement coverage matrix, drift detection, and human-approved Confluence redlines.
            </Text>
          </Stack>
          <Inline space="space.100" alignBlock="center">
            <Textfield
              name="epicOverride"
              placeholder="Optional Epic (e.g. PAY-100)"
              defaultValue=""
              onChange={(e) => { epicInputRef.current = e?.target?.value ?? ''; }}
            />
            <Button appearance="primary" isDisabled={loading} onClick={() => loadState(epicInputRef.current)}>
              {loading ? 'Scanning...' : 'Re-scan'}
            </Button>
          </Inline>
        </Inline>

        {error && (
          <SectionMessage appearance="error" title="Action failed">
            <Text>{error}</Text>
          </SectionMessage>
        )}

        {notice && (
          <SectionMessage appearance="success" title="Updated">
            <Text>{notice}</Text>
          </SectionMessage>
        )}

        {loading && !analysis && (
          <Inline space="space.100" alignBlock="center">
            <Spinner />
            <Text>Parsing Confluence PRD and discovering linked Jira work...</Text>
          </Inline>
        )}

        {analysis?.truncation?.truncated && (
          <SectionMessage appearance="warning" title="Jira issue results truncated">
            <Text>
              Showing the first {analysis.truncation.fetchedIssues} Jira issues (cap: {analysis.truncation.maxIssues}).
              Some child issues beyond the cap were not scanned.
            </Text>
          </SectionMessage>
        )}

        {summary && (
          <Inline space="space.150" shouldWrap>
            <Lozenge appearance={healthAppearance(summary.healthScore)} isBold>
              Health: {summary.healthScore}/100
            </Lozenge>
            <Lozenge appearance="inprogress">
              Verified Coverage: {summary.coveragePercent}% ({summary.coveredRequirements}/{summary.activeRequirements})
            </Lozenge>
            {summary.suggestedRequirements > 0 && (
              <Lozenge appearance="moved">
                Incl. Weak Lexical: {summary.includingSuggestedPercent}%
              </Lozenge>
            )}
            <Lozenge appearance={summary.statusMismatchCount > 0 ? 'removed' : 'success'}>
              Status Mismatches: {summary.statusMismatchCount}
            </Lozenge>
            <Lozenge appearance={summary.gapCount > 0 ? 'removed' : 'success'}>
              Gaps: {summary.gapCount}
            </Lozenge>
            <Lozenge appearance={summary.scopeCreepCount > 0 ? 'moved' : 'success'}>
              Scope Creep: {summary.scopeCreepCount}
            </Lozenge>
            <Lozenge appearance={summary.commentCandidateCount > 0 ? 'moved' : 'default'}>
              Comment Signals: {summary.commentCandidateCount}
            </Lozenge>
            {analysis?.epic?.key && (
              <Lozenge appearance="default">
                Epic: {analysis.epic.key} ({analysis.discoveryMethod})
              </Lozenge>
            )}
          </Inline>
        )}

        <Tabs id="specdrift-tabs">
          <TabList>
            <Tab>Coverage Matrix ({rows.length})</Tab>
            <Tab>Drift Items ({drifts.length})</Tab>
            <Tab>
              Pending Redlines <Badge appearance={pendingCount > 0 ? 'important' : 'default'}>{pendingCount}</Badge>
            </Tab>
            <Tab>Empty-Site Demo</Tab>
          </TabList>

          <TabPanel>
            <Box paddingBlockStart="space.150">
              <Stack space="space.200">
                {rows.length === 0 ? (
                  <SectionMessage appearance="information" title="No requirements parsed on this page yet">
                    <Text>
                      Add requirement bullets, acceptance criteria, or a requirements table to this Confluence page,
                      or use the Empty-Site Demo tab to seed a sample PRD + drifted Epic.
                    </Text>
                  </SectionMessage>
                ) : (
                  <DynamicTable
                    head={matrixHead}
                    rows={matrixTableRows}
                    emptyView="No requirements found."
                  />
                )}

                {unmappedIssues.length > 0 && (
                  <Stack space="space.100">
                    <Heading as="h4">Unmapped Jira Issues (Potential Scope Creep)</Heading>
                    {unmappedIssues.map((iss) => (
                      <Inline key={iss.key} space="space.100" alignBlock="center">
                        <Code>{iss.key}</Code>
                        <Text>{iss.summary}</Text>
                        <Lozenge appearance={iss.isDropped ? 'default' : 'moved'}>{iss.status}</Lozenge>
                      </Inline>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Box>
          </TabPanel>

          <TabPanel>
            <Box paddingBlockStart="space.150">
              <Stack space="space.150">
                {drifts.length === 0 ? (
                  <SectionMessage appearance="success" title="No deterministic drifts detected">
                    <Text>All in-scope requirements match active linked Jira work with no unmapped scope creep.</Text>
                  </SectionMessage>
                ) : (
                  drifts.map((drift) => {
                    const isActiveTicketCard = ticketDraft && ticketMeta?.driftId === drift.id;
                    const isActiveRedlineCard = redlineForm && redlineForm.driftId === drift.id;
                    return (
                      <Box key={drift.id} padding="space.150">
                        <Stack space="space.075">
                          <Inline space="space.100" alignBlock="center">
                            <Lozenge appearance={severityAppearance(drift.severity)} isBold>
                              {String(drift.severity || 'medium').toUpperCase()}
                            </Lozenge>
                            <Lozenge appearance="default">{drift.type}</Lozenge>
                            {drift.requirementId && <Code>{drift.requirementId}</Code>}
                            {drift.issueKey && <Code>{drift.issueKey}</Code>}
                          </Inline>
                          <Text><Strong>{drift.summary}</Strong></Text>
                          {(drift.evidence ?? []).map((ev, idx) => (
                            <Text key={`${drift.id}-ev-${idx}`}>• {ev}</Text>
                          ))}
                          <Inline space="space.100">
                            {drift.type === 'requirement_gap' && (
                              <Button
                                appearance="primary"
                                isDisabled={busyKey === `draft-ticket-${drift.id}`}
                                onClick={() => handleDraftTicket(drift)}
                              >
                                Draft Missing Jira Ticket
                              </Button>
                            )}
                            {drift.type !== 'requirement_gap' && (
                              <Button
                                appearance="default"
                                onClick={() => openRedlineComposer(drift)}
                              >
                                Suggest Redline Comment
                              </Button>
                            )}
                            {drift.commentUrl && (
                              <Link href={drift.commentUrl} openNewTab>
                                Open Jira Comment
                              </Link>
                            )}
                          </Inline>

                          {isActiveTicketCard && (
                            <SectionMessage appearance="information" title={`Confirm Missing Jira Ticket (${ticketMeta.requirementId})`}>
                              <Stack space="space.100">
                                <Text>
                                  <Strong>Project:</Strong> <Code>{ticketMeta.projectKey}</Code>
                                  {ticketMeta.epicKey ? ' | Parent Epic: ' : ''}
                                  {ticketMeta.epicKey && <Code>{ticketMeta.epicKey}</Code>}
                                </Text>
                                <Text>
                                  <Strong>Summary:</Strong> {ticketDraft.jiraIssuePayload?.fields?.summary}
                                </Text>
                                <Inline space="space.100">
                                  <Button
                                    appearance="primary"
                                    isDisabled={busyKey === 'confirm-ticket'}
                                    onClick={handleConfirmTicket}
                                  >
                                    {busyKey === 'confirm-ticket' ? 'Creating...' : 'Confirm & Create Jira Ticket'}
                                  </Button>
                                  <Button appearance="subtle" onClick={() => { setTicketDraft(null); setTicketMeta(null); }}>
                                    Cancel
                                  </Button>
                                </Inline>
                              </Stack>
                            </SectionMessage>
                          )}

                          {isActiveRedlineCard && (
                            <SectionMessage
                              key={`redline-editor-${redlineForm.driftId}`}
                              appearance="warning"
                              title={`Draft Suggested Redline (${redlineForm.requirementId || 'Spec'})`}
                            >
                              <Stack space="space.100">
                                <Text><Strong>Rationale:</Strong></Text>
                                <Textfield
                                  name={`rationale-${redlineForm.driftId}`}
                                  defaultValue={redlineForm.defaultRationale}
                                  onChange={(e) => { redlineInputRef.current.rationale = e?.target?.value ?? ''; }}
                                />
                                <Text><Strong>Proposed Confluence wording</Strong> (posted as a reviewable footer comment first):</Text>
                                <TextArea
                                  name={`proposed-${redlineForm.driftId}`}
                                  defaultValue={redlineForm.defaultProposed}
                                  onChange={(e) => { redlineInputRef.current.proposedText = e?.target?.value ?? ''; }}
                                />
                                {redlinePreview && (
                                  <Box padding="space.100">
                                    <Stack space="space.075">
                                      <Inline space="space.100" alignBlock="center">
                                        <Lozenge appearance="inprogress">Preview Ready</Lozenge>
                                        <Code>{redlinePreview.requirementId}</Code>
                                        {redlinePreview.sectionHeading && <Text>{redlinePreview.sectionHeading}</Text>}
                                      </Inline>
                                      {redlinePreview.currentText && (
                                        <Text><Strong>Current spec:</Strong> {redlinePreview.currentText}</Text>
                                      )}
                                      <Text><Strong>Proposed redline:</Strong> {redlinePreview.proposedText}</Text>
                                      <Text><Strong>Rationale:</Strong> {redlinePreview.rationale}</Text>
                                      {(redlinePreview.citations ?? []).map((cit, idx) => (
                                        <Link key={`prev-cit-${idx}`} href={cit.url} openNewTab>
                                          Citation: {cit.label}
                                        </Link>
                                      ))}
                                    </Stack>
                                  </Box>
                                )}
                                <Inline space="space.100">
                                  <Button
                                    appearance={redlinePreview ? 'default' : 'primary'}
                                    isDisabled={busyKey === 'preview-redline'}
                                    onClick={handlePreviewRedline}
                                  >
                                    {busyKey === 'preview-redline'
                                      ? 'Preparing...'
                                      : redlinePreview ? 'Update Preview' : 'Preview Redline Comment'}
                                  </Button>
                                  {redlinePreview && (
                                    <Button
                                      appearance="primary"
                                      isDisabled={busyKey === 'confirm-redline'}
                                      onClick={handleConfirmRedline}
                                    >
                                      {busyKey === 'confirm-redline' ? 'Posting...' : 'Post Suggested Redline Comment'}
                                    </Button>
                                  )}
                                  <Button appearance="subtle" onClick={() => { setRedlineForm(null); setRedlinePreview(null); }}>
                                    Cancel
                                  </Button>
                                </Inline>
                              </Stack>
                            </SectionMessage>
                          )}
                        </Stack>
                      </Box>
                    );
                  })
                )}
              </Stack>
            </Box>
          </TabPanel>

          <TabPanel>
            <Box paddingBlockStart="space.150">
              <Stack space="space.150">
                {pendingRedlinesMeta?.truncated && (
                  <SectionMessage appearance="warning" title="Pending redlines list truncated">
                    <Text>
                      Showing the latest {pendingRedlinesMeta.shownCount} of {pendingRedlinesMeta.totalCount} redline suggestions
                      (index cap: {pendingRedlinesMeta.cap}).
                    </Text>
                  </SectionMessage>
                )}
                {pendingRedlines.length === 0 ? (
                  <SectionMessage appearance="information" title="No suggested redlines yet">
                    <Text>
                      Redlines suggested via MCP, Rovo Agent, or the Drift Items tab appear here for one-click human approval.
                    </Text>
                  </SectionMessage>
                ) : (
                  pendingRedlines.map((rec) => (
                    <Box key={rec.suggestionId} padding="space.150">
                      <Stack space="space.075">
                        <Inline space="space.100" alignBlock="center">
                          <Code>{rec.requirementId}</Code>
                          <Lozenge appearance={rec.status === 'approved' ? 'success' : rec.isStale ? 'removed' : 'moved'}>
                            {rec.status === 'approved'
                              ? `Approved (v${rec.appliedVersion})`
                              : rec.isStale
                                ? `Stale (suggested on v${rec.basePageVersion}, page now v${analysis?.spec?.version})`
                                : 'Pending Approval'}
                          </Lozenge>
                          <Text>{rec.sectionHeading}</Text>
                        </Inline>
                        <Text><Strong>Proposed wording:</Strong> {rec.proposedText}</Text>
                        {rec.rationale && <Text><Strong>Rationale:</Strong> {rec.rationale}</Text>}
                        {(rec.citations ?? []).map((cit, idx) => (
                          <Link key={`${rec.suggestionId}-c-${idx}`} href={cit.url} openNewTab>
                            Citation: {cit.label}
                          </Link>
                        ))}
                        {rec.status === 'pending_approval' && rec.isStale && (
                          <SectionMessage appearance="warning" title="Page edited since suggestion">
                            <Text>
                              This redline targets page version {rec.basePageVersion}, but the page is now version {analysis?.spec?.version}.
                              Re-scan and create a fresh redline suggestion before applying.
                            </Text>
                          </SectionMessage>
                        )}
                        {rec.status === 'pending_approval' && (
                          <Button
                            appearance="primary"
                            isDisabled={rec.isStale || busyKey === `approve-${rec.suggestionId}`}
                            onClick={() => handleApproveRedline(rec)}
                          >
                            {busyKey === `approve-${rec.suggestionId}` ? 'Applying...' : 'Approve & Apply Redline (Version-Locked)'}
                          </Button>
                        )}
                      </Stack>
                    </Box>
                  ))
                )}
              </Stack>
            </Box>
          </TabPanel>

          <TabPanel>
            <Box paddingBlockStart="space.150">
              <Stack space="space.150">
                <SectionMessage appearance="information" title="Empty-Site Fallback Demo">
                  <Text>
                    SpecTally works on any real Confluence PRD and Jira Epic. If you are evaluating on an empty test site,
                    seed an isolated sample PRD + Epic + 5 drifted tickets + 2 contradicting comments below.
                  </Text>
                </SectionMessage>

                {!seedPreview ? (
                  <Button
                    appearance="default"
                    isDisabled={busyKey === 'preview-seed'}
                    onClick={handlePreviewSeed}
                  >
                    {busyKey === 'preview-seed' ? 'Preparing Preview...' : 'Seed Sample PRD + Drifted Epic'}
                  </Button>
                ) : (
                  <SectionMessage appearance="warning" title="Confirm Demo Seeding">
                    <Stack space="space.100">
                      <Text>
                        Will seed 1 sample Confluence PRD in space {seedPreview.spaceName ?? seedPreview.spaceId} and 1 Jira Epic + 5 drifted issues in project {seedPreview.projectKey}.
                      </Text>
                      <Inline space="space.100">
                        <Button
                          appearance="primary"
                          isDisabled={busyKey === 'confirm-seed'}
                          onClick={handleConfirmSeed}
                        >
                          {busyKey === 'confirm-seed' ? 'Seeding...' : 'Confirm & Seed Demo'}
                        </Button>
                        <Button appearance="subtle" onClick={() => setSeedPreview(null)}>
                          Cancel
                        </Button>
                      </Inline>
                    </Stack>
                  </SectionMessage>
                )}

                {seedResult && (
                  <SectionMessage appearance="success" title="Sample PRD + Drifted Epic Ready">
                    <Stack space="space.075">
                      <Text>
                        Created page <Strong>{seedResult.pageTitle}</Strong> (ID: <Code>{seedResult.pageId}</Code>)
                        and Epic <Code>{seedResult.epicKey}</Code> with {seedResult.issuesCreated.join(', ')}.
                      </Text>
                      {seedResult.pageUrl && (
                        <Link href={seedResult.pageUrl} openNewTab>
                          Open Seeded Confluence PRD
                        </Link>
                      )}
                    </Stack>
                  </SectionMessage>
                )}
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
