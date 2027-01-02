"use strict";

async function runIssueClaimGate({ github, context }) {
  // The ruleset queues one PR per group. Recheck the live claim at landing.
  const { pull_request, merge_group } = context.payload;
  const number = pull_request?.number ?? Number(merge_group.head_ref.match(/\/pr-(\d+)(?:-[^/]+)?$/)?.[1]);
  if (!number) throw new Error("Cannot identify the queued PR");
  const { owner, repo } = context.repo;
  const { repository } = await github.graphql(
    `
    query ($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        id
        pullRequest(number: $number) {
          author { login }
          closingIssuesReferences(first: 100) {
            nodes {
              state
              repository { id }
              assignees(first: 100) { nodes { login } }
            }
          }
        }
      }
    }`,
    { owner, repo, number },
  );
  const pr = repository.pullRequest;
  const claimed = pr.closingIssuesReferences.nodes.some(
    (issue) =>
      issue.repository.id === repository.id &&
      issue.state === "OPEN" &&
      issue.assignees.nodes.some((user) => user.login === pr.author.login),
  );
  if (!claimed) {
    throw new Error("Link an open issue assigned to the PR author (e.g. Fixes #123), then rerun.");
  }
}

module.exports = { runIssueClaimGate };
