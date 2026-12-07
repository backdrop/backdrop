/**
 * Links a pull request to its issue in backdrop/backdrop-issues.
 *
 * Backdrop's issues live in a separate repository, so "Fixes #1234" in a PR
 * description links to the wrong place (PR or issue #1234 in this
 * repository), and "Issue 1234" links nowhere. This rewrites such references
 * in the PR description to the full issue URL, which GitHub turns into a
 * cross-repository link that also shows up on the issue's timeline.
 *
 * If the description has no reference but the title does (for example
 * "Issue #1234: Fix something."), "Fixes <URL>" is added to the description.
 * The title is never changed, since GitHub does not link URLs in titles.
 *
 * Run through actions/github-script:
 *   const run = require('./.github/misc/link-issue.js');
 *   await run({github, context, core});
 */

const ISSUES_REPO = process.env.LINK_ISSUES_REPO || 'backdrop/backdrop-issues';

// A keyword followed by an issue number: "Fixes #1234", "Closes: 1234",
// "Issue #1234", "issue 1234", "Related to #1234", "See #1234".
const KEYWORDS = 'fix(?:es|ed)?|close[sd]?|resolve[sd]?|issue|related\\s+to|refs?|see|part\\s+of|follow[- ]?up\\s+(?:to|of|for)';
const REFERENCE = new RegExp(`\\b(${KEYWORDS})(\\s*:?\\s*)#?(\\d{1,6})\\b(?![/\\w])`, 'gi');

// Parts of the description that must never be rewritten.
const PROTECTED = /```[\s\S]*?(?:```|$)|`[^`\n]*`|<!--[\s\S]*?-->|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|\b[\w.-]+\/[\w.-]+#\d+/g;

function issueUrl(number) {
  return `https://github.com/${ISSUES_REPO}/issues/${number}`;
}

/**
 * Finds the issue number in a PR title, such as "Issue #1234: ...".
 */
function numberFromTitle(title) {
  const m = new RegExp(`^\\s*(?:${KEYWORDS})\\s*:?\\s*#?(\\d{1,6})\\b`, 'i').exec(title || '');
  return m ? Number(m[1]) : null;
}

/**
 * Returns whether the body already links to the issue repository.
 */
function linkedNumbers(body) {
  const escaped = ISSUES_REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`github\\.com/${escaped}/issues/(\\d+)|\\b${escaped}#(\\d+)`, 'gi');
  const found = new Set();
  for (const m of (body || '').matchAll(re)) {
    found.add(Number(m[1] || m[2]));
  }
  return found;
}

/**
 * Rewrites the body, linking issue references to the issue repository.
 *
 * @param {string} title
 *   The PR title.
 * @param {string} body
 *   The PR description.
 * @param {function(number): boolean} isIssue
 *   Returns whether a number is a real issue in the issue repository.
 *
 * @return {{body: string, numbers: number[]}}
 *   The new body, and the issue numbers that were linked.
 */
function rewrite(title, body, isIssue) {
  body = body || '';
  const linked = [];

  // Replace references outside the protected parts only.
  let out = '';
  let last = 0;
  const replace = (text) => text.replace(REFERENCE, (match, keyword, sep, num) => {
    const number = Number(num);
    if (!isIssue(number)) {
      return match;
    }
    linked.push(number);
    return `${keyword} ${issueUrl(number)}`;
  });
  for (const m of body.matchAll(PROTECTED)) {
    out += replace(body.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  out += replace(body.slice(last));
  body = out;

  // Nothing in the body links to an issue: fall back to the title.
  const titleNumber = numberFromTitle(title);
  if (linkedNumbers(body).size === 0 && titleNumber && isIssue(titleNumber)) {
    const line = `Fixes ${issueUrl(titleNumber)}`;
    // Fill in the pull request template's placeholder if it is still there,
    // ignoring mentions of it inside the template's HTML comments.
    let filled = false;
    body = body.replace(/<!--[\s\S]*?-->|\bFixes\s+ISSUE_URL\b|\bISSUE_URL\b/g, (match) => {
      if (filled || match.startsWith('<!--')) {
        return match;
      }
      filled = true;
      return line;
    });
    if (!filled) {
      body = body.trim() ? `${line}\n\n${body}` : line;
    }
    linked.push(titleNumber);
  }

  return { body, numbers: [...new Set(linked)] };
}

/**
 * Finds the numbers that rewrite() may link, so they can be checked first.
 */
function candidates(title, body) {
  const found = new Set();
  const unprotected = (body || '').replace(PROTECTED, ' ');
  for (const m of unprotected.matchAll(REFERENCE)) {
    found.add(Number(m[3]));
  }
  const titleNumber = numberFromTitle(title);
  if (titleNumber) {
    found.add(titleNumber);
  }
  return [...found];
}

module.exports = async ({ github, context, core, prNumber }) => {
  const { owner, repo } = context.repo;
  const number = prNumber || context.payload.pull_request.number;

  // Read the PR fresh, in case it was edited again since the event.
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });

  // Only link numbers that are real issues (not PRs) in the issue repository.
  const [issuesOwner, issuesRepo] = ISSUES_REPO.split('/');
  const valid = new Set();
  for (const n of candidates(pr.title, pr.body)) {
    try {
      const { data: issue } = await github.rest.issues.get({
        owner: issuesOwner, repo: issuesRepo, issue_number: n,
      });
      if (!issue.pull_request) {
        valid.add(n);
      }
    }
    catch (e) {
      core.info(`${ISSUES_REPO}#${n} not found; leaving it alone.`);
    }
  }

  const result = rewrite(pr.title, pr.body, (n) => valid.has(n));
  if (result.body === (pr.body || '')) {
    core.info('Description already links to its issue, or no issue was found.');
    return;
  }
  await github.rest.pulls.update({ owner, repo, pull_number: number, body: result.body });
  core.info(`Linked ${result.numbers.map((n) => `${ISSUES_REPO}#${n}`).join(', ')}.`);
};

module.exports.rewrite = rewrite;
module.exports.candidates = candidates;
