import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The full-screen "Checking subscription…" gate may appear only on a cold
// load, a real branch change, or an identity change. Navigation and silent
// revalidation for the same branch/user must keep the known snapshot on
// screen — including when the silent result says access is now denied.
const state = vi.hoisted(() => ({
  user: { id: 'qa-user' } as { id: string } | null,
  branchQueries: [] as Array<(value: unknown) => void>,
  subscriptionCalls: [] as Array<{ branch: string; resolve: (value: unknown) => void }>,
}));
vi.mock('./AuthContext', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('@/hooks/useUserRole', () => ({ useUserRole: () => ({ isSystemOwner: false, loading: false }) }));
vi.mock('@/lib/dataSync', () => ({ subscribeDataSync: () => () => {} }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({
      select: (columns: string) =>
        columns === 'tenant_id'
          ? { eq: () => ({ maybeSingle: () => Promise.resolve({ data: { tenant_id: 'qa-tenant' }, error: null }) }) }
          : columns.includes('module_key')
            ? { eq: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) }
            : {
                order: () => {
                  const promise = new Promise((resolve) => { state.branchQueries.push(resolve); });
                  return Object.assign(promise, { eq: () => promise });
                },
              },
    }),
    rpc: (_fn: string, args: { _branch_id: string }) =>
      new Promise((resolve) => { state.subscriptionCalls.push({ branch: args._branch_id, resolve }); }),
  },
}));
import { BranchProvider, useBranch } from './BranchContext';

const BRANCHES = {
  data: [
    { id: 'qa-branch', name_en: 'QA', name_ar: 'اختبار' },
    { id: 'other-branch', name_en: 'Other', name_ar: 'آخر' },
  ],
  error: null,
};
const snapshot = (accessAllowed: boolean) => ({
  data: { tenant_id: 'qa-tenant', plan_features: {}, access_allowed: accessAllowed },
  error: null,
});

function Probe() {
  const branch = useBranch();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="ready">{String(branch.branchSelectionReady)}</span>
      <span data-testid="sub-loading">{String(branch.subscriptionLoading)}</span>
      <span data-testid="access">{branch.subscription ? String(branch.subscription.access_allowed) : 'none'}</span>
      <span data-testid="branch">{branch.currentBranchId ?? 'none'}</span>
      <button onClick={() => navigate('/queue?branch=qa-branch')}>same-branch</button>
      <button onClick={() => navigate('/queue?branch=other-branch')}>other-branch</button>
      <button onClick={() => navigate('/patients')}>plain</button>
    </>
  );
}
const tree = () => (
  <MemoryRouter initialEntries={['/patients']}>
    <BranchProvider><Probe /></BranchProvider>
  </MemoryRouter>
);

async function coldLoad() {
  const view = render(tree());
  await waitFor(() => expect(state.branchQueries).toHaveLength(1));
  await act(async () => { state.branchQueries[0](BRANCHES); });
  await waitFor(() => expect(state.subscriptionCalls).toHaveLength(1));
  return view;
}

describe('subscription gate: first load only, silent revalidation after', () => {
  beforeEach(() => {
    state.user = { id: 'qa-user' };
    state.branchQueries = [];
    state.subscriptionCalls = [];
    localStorage.clear();
    sessionStorage.clear();
  });

  it('gates on cold load until the first subscription result arrives', async () => {
    await coldLoad();
    expect(screen.getByTestId('sub-loading')).toHaveTextContent('true');
    expect(screen.getByTestId('access')).toHaveTextContent('none');
    await act(async () => { state.subscriptionCalls[0].resolve(snapshot(true)); });
    await waitFor(() => expect(screen.getByTestId('sub-loading')).toHaveTextContent('false'));
    expect(screen.getByTestId('access')).toHaveTextContent('true');
    expect(screen.getByTestId('ready')).toHaveTextContent('true');
  });

  it('same-branch navigation never re-enters the gate or drops the snapshot', async () => {
    await coldLoad();
    await act(async () => { state.subscriptionCalls[0].resolve(snapshot(true)); });
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('true'));

    // Branch-aware links re-add ?branch=<current> on every navigation.
    await act(async () => { screen.getByText('same-branch').click(); });
    expect(screen.getByTestId('ready')).toHaveTextContent('true');
    expect(screen.getByTestId('sub-loading')).toHaveTextContent('false');
    expect(screen.getByTestId('access')).toHaveTextContent('true');

    // A plain path (no ?branch=) is the same branch too.
    await act(async () => { screen.getByText('plain').click(); });
    expect(screen.getByTestId('ready')).toHaveTextContent('true');
    expect(screen.getByTestId('sub-loading')).toHaveTextContent('false');
    expect(screen.getByTestId('access')).toHaveTextContent('true');
  });

  it('a readiness wobble keeps the snapshot; the silent result can still deny access', async () => {
    await coldLoad();
    await act(async () => { state.subscriptionCalls[0].resolve(snapshot(true)); });
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('true'));

    // Navigate to a pending route branch: readiness drops, but the known
    // snapshot must survive instead of being discarded.
    await act(async () => { screen.getByText('other-branch').click(); });
    expect(screen.getByTestId('access')).toHaveTextContent('true');

    // Back to the same branch before the other branch resolves: silent
    // revalidation, no gate, and an expired result closes access at once.
    await act(async () => { screen.getByText('same-branch').click(); });
    await waitFor(() => expect(state.subscriptionCalls.length).toBeGreaterThan(1));
    const revalidation = state.subscriptionCalls[state.subscriptionCalls.length - 1];
    expect(revalidation.branch).toBe('qa-branch');
    expect(screen.getByTestId('sub-loading')).toHaveTextContent('false');
    expect(screen.getByTestId('access')).toHaveTextContent('true');
    await act(async () => { revalidation.resolve(snapshot(false)); });
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('false'));
    expect(screen.getByTestId('sub-loading')).toHaveTextContent('false');
  });

  it('a real branch change gates again until that branch result arrives', async () => {
    await coldLoad();
    await act(async () => { state.subscriptionCalls[0].resolve(snapshot(true)); });
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('true'));

    await act(async () => { screen.getByText('other-branch').click(); });
    // Branch list revalidates in the background, then selection moves.
    await waitFor(() => expect(state.branchQueries.length).toBeGreaterThan(1));
    await act(async () => { state.branchQueries[state.branchQueries.length - 1](BRANCHES); });
    await waitFor(() => expect(screen.getByTestId('branch')).toHaveTextContent('other-branch'));
    await waitFor(() => expect(screen.getByTestId('sub-loading')).toHaveTextContent('true'));
    const call = state.subscriptionCalls[state.subscriptionCalls.length - 1];
    expect(call.branch).toBe('other-branch');
    await act(async () => { call.resolve(snapshot(true)); });
    await waitFor(() => expect(screen.getByTestId('sub-loading')).toHaveTextContent('false'));
    expect(screen.getByTestId('access')).toHaveTextContent('true');
  });

  it('logout discards the snapshot so the next identity starts gated', async () => {
    const view = await coldLoad();
    await act(async () => { state.subscriptionCalls[0].resolve(snapshot(true)); });
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('true'));

    state.user = null;
    view.rerender(tree());
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('none'));
    expect(screen.getByTestId('ready')).toHaveTextContent('false');
  });
});
