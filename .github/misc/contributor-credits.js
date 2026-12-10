/**
 * Builds a "Contributor credit" comment for a pull request.
 *
 * Collects everyone who participated in the PR and in the linked
 * backdrop-issues issue, works out a commit email for each, and posts a
 * comment with a suggested squash-commit message containing a "By @..." line
 * and "Co-authored-by:" trailers. The previous credit comment, found through a
 * hidden HTML marker, is deleted and replaced whenever the list changes.
 *
 * Run through actions/github-script:
 *   const run = require('./.github/misc/contributor-credits.js');
 *   await run({github, context, core});
 */

const MARKER = '<!-- backdrop-contributor-credits -->';

// Accounts that never receive credit. Bots are also skipped by account type.
const EXCLUDE = new Set(
  (process.env.CREDIT_EXCLUDE || 'dragonbot,backdrop-ci')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
);

// Repository holding the issues that PRs link to.
const ISSUES_REPO = process.env.CREDIT_ISSUES_REPO || 'backdrop/backdrop-issues';

module.exports = async ({ github, context, core, prNumber }) => {
  const { owner, repo } = context.repo;
  const number = prNumber
    || (context.payload.pull_request && context.payload.pull_request.number)
    || (context.payload.issue && context.payload.issue.number);
  if (!number) {
    core.info('No pull request number found; nothing to do.');
    return;
  }

  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  if (pr.state !== 'open') {
    core.info(`PR #${number} is ${pr.state}; skipping.`);
    return;
  }

  // login (lowercase) => { login, first: timestamp, roles: Set, email, emailSource }
  const people = new Map();
  const add = (user, role, when, email) => {
    if (!user || !user.login) {
      return;
    }
    const login = user.login;
    const key = login.toLowerCase();
    if (user.type === 'Bot' || login.endsWith('[bot]') || EXCLUDE.has(key)) {
      return;
    }
    let p = people.get(key);
    if (!p) {
      p = { login, id: user.id, first: when || '9999', roles: new Set() };
      people.set(key, p);
    }
    p.roles.add(role);
    if (when && when < p.first) {
      p.first = when;
    }
    // An email on a commit that GitHub links to this account is one the
    // account has verified, and the one the person chose to commit with.
    if (email && !p.email) {
      p.email = email;
      p.emailSource = 'PR commit';
    }
  };

  // The PR itself.
  add(pr.user, 'PR author', pr.created_at);

  const commits = await github.paginate(github.rest.pulls.listCommits, {
    owner, repo, pull_number: number, per_page: 100,
  });
  for (const c of commits) {
    add(c.author, 'commits', c.commit.author.date, c.commit.author.email);
    // Co-authored-by trailers already on PR commits.
    const trailers = c.commit.message.matchAll(/^Co-authored-by:\s*(.+?)\s*<([^>]+)>\s*$/gim);
    for (const [, , email] of trailers) {
      const login = loginFromNoreply(email);
      if (login) {
        add({ login }, 'commits', c.commit.author.date, email);
      }
    }
  }

  const reviews = await github.paginate(github.rest.pulls.listReviews, {
    owner, repo, pull_number: number, per_page: 100,
  });
  for (const r of reviews) {
    add(r.user, 'PR review', r.submitted_at);
  }

  const reviewComments = await github.paginate(github.rest.pulls.listReviewComments, {
    owner, repo, pull_number: number, per_page: 100,
  });
  for (const c of reviewComments) {
    add(c.user, 'PR review', c.created_at);
  }

  const prComments = await github.paginate(github.rest.issues.listComments, {
    owner, repo, issue_number: number, per_page: 100,
  });
  for (const c of prComments) {
    if (!c.body || !c.body.includes(MARKER)) {
      add(c.user, 'PR comment', c.created_at);
    }
  }

  // The linked issue(s) in the issues repository.
  const [issuesOwner, issuesRepo] = ISSUES_REPO.split('/');
  const issueNumbers = findIssueNumbers(pr.body || '', ISSUES_REPO);
  for (const issueNumber of issueNumbers) {
    try {
      const { data: issue } = await github.rest.issues.get({
        owner: issuesOwner, repo: issuesRepo, issue_number: issueNumber,
      });
      add(issue.user, 'issue author', issue.created_at);
      const issueComments = await github.paginate(github.rest.issues.listComments, {
        owner: issuesOwner, repo: issuesRepo, issue_number: issueNumber, per_page: 100,
      });
      for (const c of issueComments) {
        add(c.user, 'issue comment', c.created_at);
      }
    }
    catch (e) {
      core.warning(`Could not read ${ISSUES_REPO}#${issueNumber}: ${e.message}`);
    }
  }

  // Order: PR author first, then everyone else by first participation.
  const prAuthorKey = pr.user.login.toLowerCase();
  const list = [...people.values()].sort((a, b) => {
    if (a.login.toLowerCase() === prAuthorKey) return -1;
    if (b.login.toLowerCase() === prAuthorKey) return 1;
    return a.first < b.first ? -1 : a.first > b.first ? 1 : 0;
  });

  // Fill in names and emails.
  for (const p of list) {
    let profile = {};
    try {
      ({ data: profile } = await github.rest.users.getByUsername({ username: p.login }));
      p.id = profile.id;
    }
    catch (e) {
      core.warning(`Could not load profile for ${p.login}: ${e.message}`);
    }
    p.name = profile.name || p.login;

    if (!p.email) {
      // The email on their latest commit to this repository: what they
      // actually commit with, and verified because GitHub links it to them.
      try {
        const { data: recent } = await github.rest.repos.listCommits({
          owner, repo, author: p.login, per_page: 1,
        });
        if (recent.length && recent[0].commit.author.email) {
          p.email = recent[0].commit.author.email;
          p.emailSource = `latest ${repo} commit`;
        }
      }
      catch (e) {
        core.warning(`Could not list commits for ${p.login}: ${e.message}`);
      }
    }
    if (!p.email && profile.email) {
      p.email = profile.email;
      p.emailSource = 'public profile';
    }
    if (!p.email && p.id) {
      p.email = `${p.id}+${p.login}@users.noreply.github.com`;
      p.emailSource = 'GitHub noreply';
    }
  }

  const body = buildComment(pr, issueNumbers, list);

  // Replace the previous credit comment, unless nothing changed.
  const previous = prComments.filter((c) => c.body && c.body.includes(MARKER));
  if (previous.length === 1 && previous[0].body.trim() === body.trim()) {
    core.info('Credit comment is already up to date.');
    return;
  }
  for (const c of previous) {
    await github.rest.issues.deleteComment({ owner, repo, comment_id: c.id });
  }
  await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
  core.info(`Posted credits for ${list.length} contributor(s).`);
};

/**
 * Finds issue numbers in the issues repository that a PR body links to.
 */
function findIssueNumbers(body, issuesRepo) {
  const escaped = issuesRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`github\\.com/${escaped}/issues/(\\d+)`, 'gi'),
    new RegExp(`\\b${escaped}#(\\d+)`, 'gi'),
  ];
  const found = new Set();
  for (const re of patterns) {
    for (const m of body.matchAll(re)) {
      found.add(Number(m[1]));
    }
  }
  return [...found];
}

/**
 * Returns the login from a GitHub noreply address, if it is one.
 */
function loginFromNoreply(email) {
  const m = /^(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com$/i.exec(email);
  return m ? m[1] : null;
}

/**
 * Joins items as "a", "a and b", or "a, b, and c".
 */
function joinList(items) {
  if (items.length < 3) {
    return items.join(' and ');
  }
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function buildComment(pr, issueNumbers, list) {
  let title = pr.title.trim();
  if (issueNumbers.length && !/^Security #\d+/i.test(title)) {
    // Normalize "Issue 123:", "Issue #123.", etc. to "Issue #123: ".
    title = `Issue #${issueNumbers[0]}: ${title.replace(/^Issue\s*#?\d+\s*[:.\-]?\s*/i, '')}`;
  }
  if (!/[.!?…]$/.test(title)) {
    title += '.';
  }

  const byLine = list.length
    ? `By ${joinList(list.map((p) => `@${p.login}`))}.`
    : '';

  // The squash commit is authored by the PR author, so they need no trailer.
  const prAuthorKey = pr.user.login.toLowerCase();
  const trailers = list
    .filter((p) => p.login.toLowerCase() !== prAuthorKey && p.email)
    .map((p) => `Co-authored-by: ${p.name} <${p.email}>`);

  const message = [title, '', byLine, ...(trailers.length ? ['', ...trailers] : [])]
    .join('\n').trim();

  // Logins appear only inside code spans and blocks so nobody is pinged.
  const rows = list.map((p) =>
    `| \`${p.login}\` | ${escapeCell(p.name)} | ${[...p.roles].join(', ')} | ${p.emailSource || 'none found'} |`
  );

  return [
    MARKER,
    '### Contributor credit',
    '',
    'Suggested squash-merge commit message (remove anyone who should not be credited):',
    '',
    '````',
    message,
    '````',
    '',
    '<details><summary>Where each contributor and email came from</summary>',
    '',
    '| GitHub | Name | Participation | Email source |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    'Emails are chosen in this order: the address on their commits in this PR, the address on their latest commit to this repository, their public profile email, and finally their GitHub noreply address. All of these are linked to their account, so GitHub attributes the commit to them.',
    '',
    '</details>',
    '',
    '<sub>This comment is regenerated when the PR changes.</sub>',
  ].join('\n');
}

function escapeCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/[<>]/g, '');
}
