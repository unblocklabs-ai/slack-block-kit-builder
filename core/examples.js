/**
 * Curated Slack Block Kit templates for humans and AI agents.
 */

export const EXAMPLES = [
  {
    id: 'agent-deploy',
    name: 'Agent Deploy Status',
    payload: {
      blocks: [
        {
          type: 'header',
          text: {
            type: 'plain_text',
            text: ':rocket: Production Deploy Complete',
            emoji: true
          }
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '*api-gateway* `v2.14.0` is live on `eu-central-1` with zero health-check regressions. Triggered by <@U01RICO|rico>.'
          }
        },
        {
          type: 'section',
          fields: [
            { type: 'mrkdwn', text: '*Environment*\nProduction' },
            { type: 'mrkdwn', text: '*Duration*\n1m 42s' },
            { type: 'mrkdwn', text: '*Commit*\n`9f4c21a` (<https://github.com/unblocklabs-ai/slack-block-kit-builder|diff>)' },
            { type: 'mrkdwn', text: '*Error Rate*\n:large_green_circle: `0.02%` (-0.04%)' }
          ]
        },
        { type: 'divider' },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              text: { type: 'plain_text', text: 'View Logs', emoji: true },
              style: 'primary',
              action_id: 'deploy_view_logs',
              url: 'https://github.com/unblocklabs-ai/slack-block-kit-builder'
            },
            {
              type: 'button',
              text: { type: 'plain_text', text: 'Run Smoke Tests', emoji: true },
              action_id: 'deploy_smoke_test',
              value: 'v2.14.0'
            },
            {
              type: 'button',
              text: { type: 'plain_text', text: 'Rollback', emoji: true },
              style: 'danger',
              action_id: 'deploy_rollback',
              value: 'v2.13.9'
            }
          ]
        },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: ':robot_face: Checked by *Deploy Agent* • <#C01OPS|ops-deploys> • <!date^1796028060^{date_short_pretty} at {time}|Nov 30, 9:41 AM>'
            }
          ]
        }
      ]
    }
  },
  {
    id: 'approval-modal',
    name: 'Approval Modal',
    payload: {
      type: 'modal',
      title: { type: 'plain_text', text: 'Approve Infra Change', emoji: true },
      submit: { type: 'plain_text', text: 'Approve & Apply', emoji: true },
      close: { type: 'plain_text', text: 'Cancel', emoji: true },
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: 'Review the planned change before the agent executes `terraform apply` on *hetzner-prod*.'
          }
        },
        {
          type: 'section',
          fields: [
            { type: 'mrkdwn', text: '*Resources*\n`+1` add, `~2` change, `-0` destroy' },
            { type: 'mrkdwn', text: '*Risk Level*\n:large_yellow_circle: Medium' }
          ]
        },
        { type: 'divider' },
        {
          type: 'input',
          block_id: 'window_block',
          label: { type: 'plain_text', text: 'Execution Window', emoji: true },
          element: {
            type: 'static_select',
            action_id: 'execution_window',
            placeholder: { type: 'plain_text', text: 'Choose when to run' },
            initial_option: {
              text: { type: 'plain_text', text: 'Immediately' },
              value: 'now'
            },
            options: [
              { text: { type: 'plain_text', text: 'Immediately' }, value: 'now' },
              { text: { type: 'plain_text', text: 'Next maintenance window (02:00 UTC)' }, value: 'maintenance' }
            ]
          }
        },
        {
          type: 'input',
          block_id: 'notes_block',
          optional: true,
          label: { type: 'plain_text', text: 'Reviewer Notes', emoji: true },
          hint: { type: 'plain_text', text: 'Logged to the audit trail alongside the plan hash.' },
          element: {
            type: 'plain_text_input',
            action_id: 'reviewer_notes',
            multiline: true,
            placeholder: { type: 'plain_text', text: 'Optional rollback instructions or context...' }
          }
        }
      ]
    }
  },
  {
    id: 'table-and-rich-text',
    name: 'Table & Rich Text Report',
    payload: {
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: ':bar_chart: Weekly Agent Fleet Summary', emoji: true }
        },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: [
                { type: 'text', text: 'All ' },
                { type: 'text', text: '3 worker nodes', style: { bold: true } },
                { type: 'text', text: ' stayed within SLO this week. Highlights:' }
              ]
            },
            {
              type: 'rich_text_list',
              style: 'bullet',
              indent: 0,
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'text', text: 'Zero unrecovered crash loops across ' },
                    { type: 'text', text: 'honcho-api', style: { code: true } }
                  ]
                },
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'text', text: 'Median PR review turnaround dropped to ' },
                    { type: 'text', text: '4m 12s', style: { bold: true } }
                  ]
                }
              ]
            }
          ]
        },
        {
          type: 'table',
          column_settings: [
            { align: 'left', is_wrapped: true },
            { align: 'right' },
            { align: 'right' },
            { align: 'center' }
          ],
          rows: [
            [
              { type: 'raw_text', text: 'Agent' },
              { type: 'raw_text', text: 'Runs' },
              { type: 'raw_text', text: 'Success' },
              { type: 'raw_text', text: 'Status' }
            ],
            [
              { type: 'raw_text', text: 'triage-bot' },
              { type: 'raw_text', text: '148' },
              { type: 'raw_text', text: '99.3%' },
              {
                type: 'rich_text',
                elements: [
                  {
                    type: 'rich_text_section',
                    elements: [{ type: 'emoji', name: 'large_green_circle' }]
                  }
                ]
              }
            ],
            [
              { type: 'raw_text', text: 'deploy-guard' },
              { type: 'raw_text', text: '42' },
              { type: 'raw_text', text: '100%' },
              {
                type: 'rich_text',
                elements: [
                  {
                    type: 'rich_text_section',
                    elements: [{ type: 'emoji', name: 'large_green_circle' }]
                  }
                ]
              }
            ],
            [
              { type: 'raw_text', text: 'billing-sync' },
              { type: 'raw_text', text: '31' },
              { type: 'raw_text', text: '93.5%' },
              {
                type: 'rich_text',
                elements: [
                  {
                    type: 'rich_text_section',
                    elements: [{ type: 'emoji', name: 'large_yellow_circle' }]
                  }
                ]
              }
            ]
          ]
        }
      ]
    }
  },
  {
    id: 'incident-attachment',
    name: 'Incident Alert (Attachment)',
    payload: {
      attachments: [
        {
          color: 'danger',
          blocks: [
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: ':rotating_light: *P2 Incident: Elevated 5xx on `checkout-api`*\n5xx rate jumped to *4.8%* over the last 5 minutes. <!here>'
              },
              accessory: {
                type: 'overflow',
                action_id: 'incident_overflow',
                options: [
                  { text: { type: 'plain_text', text: 'Silence 30m' }, value: 'silence_30m' },
                  { text: { type: 'plain_text', text: 'Escalate to P1' }, value: 'escalate_p1' },
                  { text: { type: 'plain_text', text: 'Open Runbook' }, value: 'runbook', url: 'https://api.slack.com/block-kit' }
                ]
              }
            },
            {
              type: 'section',
              fields: [
                { type: 'mrkdwn', text: '*Host*\n`hetzner-01`' },
                { type: 'mrkdwn', text: '*Top Error*\n`ECONNRESET` upstream DB' }
              ]
            },
            {
              type: 'actions',
              elements: [
                {
                  type: 'button',
                  text: { type: 'plain_text', text: 'Acknowledge' },
                  style: 'primary',
                  action_id: 'inc_ack',
                  value: 'INC-402'
                },
                {
                  type: 'button',
                  text: { type: 'plain_text', text: 'Assign to Me' },
                  action_id: 'inc_assign',
                  value: 'INC-402'
                }
              ]
            }
          ]
        }
      ]
    }
  },
  {
    id: 'app-home',
    name: 'App Home Dashboard',
    payload: {
      type: 'home',
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: 'Unblock Ops Control Room', emoji: true }
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: 'Welcome back! Trigger a quick check or inspect active agent workflows below.'
          },
          accessory: {
            type: 'button',
            text: { type: 'plain_text', text: 'Refresh Status', emoji: true },
            style: 'primary',
            action_id: 'home_refresh'
          }
        },
        { type: 'divider' },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: [
                { type: 'text', text: 'Active Automations', style: { bold: true } }
              ]
            },
            {
              type: 'rich_text_list',
              style: 'bullet',
              indent: 0,
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'emoji', name: 'large_green_circle' },
                    { type: 'text', text: ' ' },
                    { type: 'text', text: 'PR Review Watcher', style: { bold: true } },
                    { type: 'text', text: ' — 4 open PRs' }
                  ]
                },
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'emoji', name: 'large_green_circle' },
                    { type: 'text', text: ' ' },
                    { type: 'text', text: 'Daily Cost Digest', style: { bold: true } },
                    { type: 'text', text: ' — next run 09:00 UTC' }
                  ]
                },
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'emoji', name: 'large_yellow_circle' },
                    { type: 'text', text: ' ' },
                    { type: 'text', text: 'Staging Cleaner', style: { bold: true } },
                    { type: 'text', text: ' — waiting on approval' }
                  ]
                }
              ]
            }
          ]
        },
        {
          type: 'context',
          elements: [
            { type: 'mrkdwn', text: 'Workspace: *Unblock Labs* • Last synced just now' }
          ]
        }
      ]
    }
  },
  {
    id: 'broken-agent-demo',
    name: 'Broken Agent Demo (Linter)',
    payload: {
      blocks: [
        {
          type: 'header',
          text: {
            type: 'mrkdwn',
            text: '*Weekly Digest*'
          }
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '### Release Notes\nWe shipped **zero-downtime deploys**! Read the [full changelog](https://example.com/changelog) or ~~rollback~~ if needed.\n• Faster builds\n• Cleaner logs\n<br>Contact ops for help.'
          }
        },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              text: { type: 'plain_text', text: 'Click me' },
              action_id: 'dup_action'
            },
            {
              type: 'button',
              text: { type: 'plain_text', text: 'Click me too' },
              action_id: 'dup_action'
            }
          ]
        }
      ]
    }
  }
];
