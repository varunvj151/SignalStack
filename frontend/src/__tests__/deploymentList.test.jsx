import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import DeploymentList from '../components/DeploymentList';

describe('DeploymentList', () => {
  it('renders loading, empty, and error retry states cleanly', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    const { rerender } = render(
      <DeploymentList deployments={[]} isLoading={true} pagination={{ page: 1, limit: 10, totalRecords: 0, totalPages: 0 }} />
    );
    expect(screen.getByText('Loading deployments...')).toBeInTheDocument();

    rerender(
      <DeploymentList deployments={[]} isLoading={false} pagination={{ page: 1, limit: 10, totalRecords: 0, totalPages: 0 }} />
    );
    expect(
      screen.getByText('No deployment events recorded for this project yet.')
    ).toBeInTheDocument();

    rerender(
      <DeploymentList
        deployments={[]}
        isLoading={false}
        error="Could not fetch deployments."
        onRetry={onRetry}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not fetch deployments.');
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders succeeded, in-progress, and failed deployments, allows valid URLs, and suppresses unsafe URLs', async () => {
    const user = userEvent.setup();
    const onStatusFilterChange = vi.fn();
    const onEnvironmentFilterChange = vi.fn();
    const onPageChange = vi.fn();

    render(
      <DeploymentList
        deployments={[
          {
            id: 'd-ok',
            provider: 'generic',
            environment: 'production',
            status: 'succeeded',
            deploymentId: 'dep_ok',
            deploymentUrl: 'https://ok.example.com',
            commitSha: '1234567abcdef',
            completedAt: '2026-12-02T10:00:00.000Z',
            eventReceivedAt: '2026-12-02T10:00:02.000Z',
          },
          {
            id: 'd-prog',
            provider: 'generic',
            environment: 'preview',
            status: 'in_progress',
            deploymentId: 'dep_prog',
            deploymentUrl: 'javascript:alert(1)',
            startedAt: '2026-12-02T10:05:00.000Z',
            eventReceivedAt: '2026-12-02T10:05:01.000Z',
          },
          {
            id: 'd-fail',
            provider: 'generic',
            environment: 'staging',
            status: 'failed',
            deploymentId: 'dep_fail',
            deploymentUrl: null,
            failureMessage: 'Docker build step failed',
            completedAt: '2026-12-02T10:10:00.000Z',
            eventReceivedAt: '2026-12-02T10:10:01.000Z',
          },
        ]}
        pagination={{ page: 1, limit: 10, totalRecords: 15, totalPages: 2 }}
        onStatusFilterChange={onStatusFilterChange}
        onEnvironmentFilterChange={onEnvironmentFilterChange}
        onPageChange={onPageChange}
      />
    );

    expect(screen.getByText('SUCCEEDED')).toBeInTheDocument();
    expect(screen.getByText('IN PROGRESS')).toBeInTheDocument();
    expect(screen.getByText('FAILED')).toBeInTheDocument();
    expect(screen.getByText('Docker build step failed')).toBeInTheDocument();
    expect(screen.getByText('1234567')).toBeInTheDocument();

    // Only the safe HTTPS deployment URL renders a link; javascript: URL is blocked.
    const urlLinks = screen.getAllByRole('link', { name: 'Open URL' });
    expect(urlLinks).toHaveLength(1);
    expect(urlLinks[0]).toHaveAttribute('href', 'https://ok.example.com');

    await user.selectOptions(screen.getByLabelText('Filter deployments by status'), 'failed');
    expect(onStatusFilterChange).toHaveBeenCalledWith('failed');

    await user.selectOptions(screen.getByLabelText('Filter deployments by environment'), 'staging');
    expect(onEnvironmentFilterChange).toHaveBeenCalledWith('staging');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});
