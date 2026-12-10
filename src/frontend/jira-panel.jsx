import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Code,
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

const JiraSpecPanel = () => {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key ? String(context.extension.issue.key) : null;

  const pageOverrideRef = useRef('');
  const redlineInputRef = useRef({ rationale: '', proposedText: '' });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [panelMeta, setPanelMeta] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [pendingRedlines, setPendingRedlines] = useState([]);
  const [pendingRedlinesMeta, setPendingRedlinesMeta] = useState(null);

  const [ticketDraft, setTicketDraft] = useState(null);
  const [ticketMeta, setTicketMeta] = useState(null);
  const [redlineForm, setRedlineForm] = useState(null);
  const [redlinePreview, setRedlinePreview] = useState(null);
  const [busyKey, setBusyKey] = useState(null);

  const loadState = useCallback(async (overridePage = pageOverrideRef.current, { preserveNotice = false } = {}) => {
    if (!issueKey) return;
    setLoading(true);
    setError(null);
    if (!preserveNotice) setNotice(null);
    setTicketDraft(null);
    setTicketMeta(null);
    setRedlineForm(null);
    setRedlinePreview(null);
    try {
      const res = await invoke('getJiraPanelState', {
        issueKey,
        pageOverride: String(overridePage ?? '').trim() || undefined
      });
      if (res?.error) {
        setError(res.error);
      }
      setPanelMeta({
        linked: Boolean(res?.linked),
        issueKey: res?.issueKey ?? issueKey,
        epicKey: res?.epicKey ?? null,
        focusedIssueKey: res?.focusedIssueKey ?? null,
        prdDiscoveryMethod: res?.prdDiscoveryMethod ?? 'none_found'
      });
      setAnalysis(res?.analysis ?? null);
      setPendingRedlines(Array.isArray(res?.pendingRedlines) ? res.pendingRedlines : []);
      setPendingRedlinesMeta(res?.pendingRedlinesMeta ?? null);
    } catch (err) {
      if (!preserveNotice) {
        setError(err?.message || 'Failed to scan linked Confluence PRD.');
      }
    } finally {
      setLoading(false);
    }
  }, [issueKey]);

  useEffect(() => {
    if (issueKey) {
      loadState('');
    }
  }, [issueKey, loadState]);

  const linkedPageId = analysis?.spec?.pageId ?? null;

  const handleDraftTicket = async (drift) => {
    if (!linkedPageId) return;
    const epicKey = analysis?.epic?.key || panelMeta?.epicKey || '';
    const projectKey = (epicKey || issueKey || '').split('-')[0];
    setBusyKey(`draft-ticket-${drift.id}`);
    setError(null);
    setNotice(null);
    setRedlineForm(null);
    setRedlinePreview(null);
    try {
      const preview = await invoke('previewTicket', {
        pageId: linkedPageId,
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
      setError(err?.message || 'Could not draft missing Jira ticket.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmTicket = async () => {
    if (!linkedPageId || !ticketDraft || !ticketMeta) return;
    setBusyKey('confirm-ticket');
    setError(null);
    try {
      const created = await invoke('confirmTicket', {
        pageId: linkedPageId,
        requirementId: ticketMeta.requirementId,
        epicKey: ticketMeta.epicKey,
        projectKey: ticketMeta.projectKey,
        issueType: ticketMeta.issueType,
        draftId: ticketDraft.draftId,
        confirmNonce: ticketDraft.confirmNonce
      });
      setTicketDraft(null);
      setTicketMeta(null);
      setNotice(`Created ${created.issueKey} (${created.summary}) and linked it to ${created.requirementId}.`);
      await loadState(pageOverrideRef.current, { preserveNotice: true });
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
      issueKey: drift.issueKey || issueKey || '',
      commentId: drift.commentId || '',
      citationUrl: drift.commentUrl || '',
      defaultRationale,
      defaultProposed
    });
  };

  const handlePreviewRedline = async () => {
    if (!linkedPageId || !redlineForm) return;
    const rationale = String(redlineInputRef.current.rationale || '').trim();
    const proposedText = String(redlineInputRef.current.proposedText || '').trim();
    setBusyKey('preview-redline');
    setError(null);
    setNotice(null);
    try {
      const preview = await invoke('previewRedline', {
        pageId: linkedPageId,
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
    if (!linkedPageId || !redlineForm || !redlinePreview) return;
    setBusyKey('confirm-redline');
    setError(null);
    try {
      const posted = await invoke('confirmRedline', {
        pageId: linkedPageId,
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
      setNotice(`Posted suggested redline comment (${posted.suggestionId}) on "${analysis?.spec?.title}". Open Pending Redlines to approve.`);
      if (posted?.pendingRedline) {
        setPendingRedlines((prev) => [
          posted.pendingRedline,
          ...prev.filter((r) => r.suggestionId !== posted.pendingRedline.suggestionId)
        ]);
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
      setNotice(`Applied approved redline ${approved.requirementId} to Confluence PRD (version ${nextVersion}).`);
      setAnalysis((prev) => (prev ? { ...prev, spec: { ...prev.spec, version: nextVersion } } : prev));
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

  const summary = analysis?.summary;
  const rows = analysis?.matrix?.rows ?? [];
  const drifts = analysis?.drifts ?? [];
  const unmappedIssues = analysis?.matrix?.unmappedIssues ?? [];
  const pendingCount = pendingRedlines.filter((r) => r.status === 'pending_approval').length;

  const focusedKey = panelMeta?.focusedIssueKey;
  const focusedRows = focusedKey
    ? rows.filter((r) => r.cells.some((c) => c.issueKey === focusedKey))
    : [];
  const focusedDrifts = focusedKey
    ? drifts.filter((d) => d.issueKey === focusedKey)
    : [];

  return (
    <Box padding="space.150">
      <Stack space="space.150">
        <Stack space="space.100">
          <Heading as="h3">SpecTally — Confluence PRD Traceability</Heading>
          {analysis?.spec?.title ? (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text><Strong>Linked PRD:</Strong> {analysis.spec.title}</Text>
              {analysis.spec.url && (
                <Link href={analysis.spec.url} openNewTab>
                  Open in Confluence
                </Link>
              )}
            </Inline>
          ) : (
            <Text>Deterministic requirement coverage matrix and redline reconciliation for Jira & Confluence.</Text>
          )}
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Textfield
              name="pageOverride"
              placeholder="Confluence URL, Page ID, or Title"
              defaultValue=""
              onChange={(e) => { pageOverrideRef.current = e?.target?.value ?? ''; }}
            />
            <Button appearance="primary" isDisabled={loading} onClick={() => loadState(pageOverrideRef.current)}>
              {loading ? 'Scanning...' : 'Re-scan'}
            </Button>
          </Inline>
        </Stack>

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
            <Text>Discovering linked Confluence PRD and evaluating coverage...</Text>
          </Inline>
        )}

        {!loading && panelMeta && !panelMeta.linked && (
          <SectionMessage appearance="information" title="No linked Confluence PRD auto-discovered">
            <Text>
              Link a Confluence PRD via Jira Remote Links or mention {panelMeta.epicKey || panelMeta.issueKey} on the Confluence page,
              or paste a Confluence page URL, ID, or title above and click Re-scan.
            </Text>
          </SectionMessage>
        )}

        {focusedKey && analysis && (
          <SectionMessage
            appearance={focusedDrifts.length > 0 ? 'warning' : focusedRows.length > 0 ? 'success' : 'information'}
            title={`This Issue (${focusedKey}) vs Confluence Spec`}
          >
            <Stack space="space.075">
              {focusedRows.length > 0 ? (
                <Text>
                  Traces to {focusedRows.length} requirement(s): {focusedRows.map((r) => r.requirementId).join(', ')}.
                </Text>
              ) : (
                <Text>
                  <Strong>Unmapped:</Strong> {focusedKey} does not currently trace to any requirement in "{analysis.spec.title}" (potential scope creep).
                </Text>
              )}
              {focusedDrifts.length > 0 && (
                <Text>
                  <Strong>{focusedDrifts.length} drift item(s) on {focusedKey}:</Strong> {focusedDrifts.map((d) => d.summary).join(' | ')}
                </Text>
              )}
            </Stack>
          </SectionMessage>
        )}

        {analysis?.truncation?.truncated && (
          <SectionMessage appearance="warning" title="Jira issue results truncated">
            <Text>
              Showing the first {analysis.truncation.fetchedIssues} Jira issues (cap: {analysis.truncation.maxIssues}).
            </Text>
          </SectionMessage>
        )}

        {summary && (
          <Inline space="space.100" shouldWrap>
            <Lozenge appearance={healthAppearance(summary.healthScore)} isBold>
              Health: {summary.healthScore}/100
            </Lozenge>
            <Lozenge appearance="inprogress">
              Verified Coverage: {summary.coveragePercent}% ({summary.coveredRequirements}/{summary.activeRequirements})
            </Lozenge>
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
          </Inline>
        )}

        {analysis && (
          <Tabs id="specdrift-jira-tabs">
            <TabList>
              <Tab>Coverage Matrix ({rows.length})</Tab>
              <Tab>Drift Items ({drifts.length})</Tab>
              <Tab>
                Pending Redlines <Badge appearance={pendingCount > 0 ? 'important' : 'default'}>{pendingCount}</Badge>
              </Tab>
            </TabList>

            <TabPanel>
              <Box paddingBlockStart="space.150">
                <Stack space="space.150">
                  {rows.length === 0 ? (
                    <SectionMessage appearance="information" title="No requirements parsed">
                      <Text>No requirements were found on the linked Confluence page.</Text>
                    </SectionMessage>
                  ) : (
                    rows.map((row) => {
                      const scopeBadge = scopeAppearance(row.scopeStatus);
                      const covBadge = coverageAppearance(row.coverageStatus);
                      return (
                        <Box key={row.requirementId} padding="space.125">
                          <Stack space="space.075">
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Code>{row.requirementId}</Code>
                              <Lozenge appearance={covBadge.appearance} isBold>{covBadge.label}</Lozenge>
                              <Lozenge appearance={scopeBadge.appearance}>{scopeBadge.label}</Lozenge>
                              {row.sectionPath?.length > 0 && (
                                <Text>{row.sectionPath.join(' > ')}</Text>
                              )}
                            </Inline>
                            <Text>{row.requirementTitle}</Text>
                            {row.cells.length === 0 ? (
                              <Text><Strong>Mapped Jira:</Strong> None</Text>
                            ) : (
                              <Inline space="space.075" alignBlock="center" shouldWrap>
                                <Text><Strong>Mapped Jira:</Strong></Text>
                                {row.cells.map((cell) => (
                                  <Inline key={`${row.requirementId}-${cell.issueKey}`} space="space.050" alignBlock="center">
                                    <Code>{cell.issueKey}</Code>
                                    <Lozenge appearance={cell.isDropped ? 'removed' : cell.strength === 'verified' ? 'success' : 'moved'}>
                                      {cell.issueStatus} ({cell.strength})
                                    </Lozenge>
                                  </Inline>
                                ))}
                              </Inline>
                            )}
                          </Stack>
                        </Box>
                      );
                    })
                  )}
                  {unmappedIssues.length > 0 && (
                    <Stack space="space.075">
                      <Heading as="h4">Unmapped Jira Issues (Potential Scope Creep)</Heading>
                      {unmappedIssues.map((iss) => (
                        <Box key={iss.key} padding="space.100">
                          <Stack space="space.050">
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              <Code>{iss.key}</Code>
                              <Lozenge appearance={iss.isDropped ? 'default' : 'moved'}>{iss.status}</Lozenge>
                            </Inline>
                            <Text>{iss.summary}</Text>
                          </Stack>
                        </Box>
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
                      <Text>All in-scope requirements match active linked Jira work.</Text>
                    </SectionMessage>
                  ) : (
                    drifts.map((drift) => {
                      const isActiveTicketCard = ticketDraft && ticketMeta?.driftId === drift.id;
                      const isActiveRedlineCard = redlineForm && redlineForm.driftId === drift.id;
                      return (
                        <Box key={drift.id} padding="space.125">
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
                                <Button appearance="default" onClick={() => openRedlineComposer(drift)}>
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
                                  <Text><Strong>Summary:</Strong> {ticketDraft.jiraIssuePayload?.fields?.summary}</Text>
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
                                key={`jira-redline-editor-${redlineForm.driftId}`}
                                appearance="warning"
                                title={`Draft Suggested Redline (${redlineForm.requirementId || 'Spec'})`}
                              >
                                <Stack space="space.100">
                                  <Text><Strong>Rationale:</Strong></Text>
                                  <Textfield
                                    name={`jira-rationale-${redlineForm.driftId}`}
                                    defaultValue={redlineForm.defaultRationale}
                                    onChange={(e) => { redlineInputRef.current.rationale = e?.target?.value ?? ''; }}
                                  />
                                  <Text><Strong>Proposed Confluence wording:</Strong></Text>
                                  <TextArea
                                    name={`jira-proposed-${redlineForm.driftId}`}
                                    defaultValue={redlineForm.defaultProposed}
                                    onChange={(e) => { redlineInputRef.current.proposedText = e?.target?.value ?? ''; }}
                                  />
                                  {redlinePreview && (
                                    <Box padding="space.100">
                                      <Stack space="space.075">
                                        <Inline space="space.100" alignBlock="center">
                                          <Lozenge appearance="inprogress">Preview Ready</Lozenge>
                                          <Code>{redlinePreview.requirementId}</Code>
                                        </Inline>
                                        {redlinePreview.currentText && (
                                          <Text><Strong>Current spec:</Strong> {redlinePreview.currentText}</Text>
                                        )}
                                        <Text><Strong>Proposed redline:</Strong> {redlinePreview.proposedText}</Text>
                                      </Stack>
                                    </Box>
                                  )}
                                  <Inline space="space.100">
                                    <Button
                                      appearance={redlinePreview ? 'default' : 'primary'}
                                      isDisabled={busyKey === 'preview-redline'}
                                      onClick={handlePreviewRedline}
                                    >
                                      {busyKey === 'preview-redline' ? 'Preparing...' : redlinePreview ? 'Update Preview' : 'Preview Redline Comment'}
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
                        Showing the latest {pendingRedlinesMeta.shownCount} of {pendingRedlinesMeta.totalCount} redlines.
                      </Text>
                    </SectionMessage>
                  )}
                  {pendingRedlines.length === 0 ? (
                    <SectionMessage appearance="information" title="No suggested redlines yet">
                      <Text>Suggested redlines for this PRD appear here for one-click human approval.</Text>
                    </SectionMessage>
                  ) : (
                    pendingRedlines.map((rec) => (
                      <Box key={rec.suggestionId} padding="space.125">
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
                          </Inline>
                          <Text><Strong>Proposed wording:</Strong> {rec.proposedText}</Text>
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
          </Tabs>
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <JiraSpecPanel />
  </React.StrictMode>
);
