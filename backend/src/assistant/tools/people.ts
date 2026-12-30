import { plain } from '../words.js';
import { ToolError, type ToolContext } from './tool.js';

// Finding the person or group someone means by its name. Only the person's own
// groups are searched, so a name from anywhere else simply isn't found.

export interface Member {
  id: string;
  name: string;
  hasAccount: boolean;
  isYou: boolean;
  groupId: string;
  groupName: string;
  groupKind: 'personal' | 'shared';
}

export interface Group {
  id: string;
  name: string;
  kind: 'personal' | 'shared';
  timezone: string;
}

export async function loadPeople({ db, user }: ToolContext): Promise<{ groups: Group[]; members: Member[] }> {
  const groups = await db<Group[]>`
    select g.id, g.name, g.kind, g.timezone
    from groups g join members me on me.group_id = g.id and me.user_id = ${user.id}
    order by (g.kind = 'personal') desc, g.created_at`;
  const members = await db<Member[]>`
    select m.id, m.name, m.user_id is not null as has_account, coalesce(m.user_id = ${user.id}, false) as is_you,
           g.id as group_id, g.name as group_name, g.kind as group_kind
    from members m
    join groups g on g.id = m.group_id
    join members me on me.group_id = g.id and me.user_id = ${user.id}
    order by (g.kind = 'personal') desc, g.created_at, m.created_at`;
  return { groups, members };
}

const ME = new Set(['me', 'myself', 'my', 'mine', 'self', 'you', 'i']);

/** The group they named: "Home". */
export function findGroup(groups: Group[], name: string): Group {
  const wanted = plain(name);
  const found = groups.find((g) => plain(g.name) === wanted) ?? groups.find((g) => plain(g.name).includes(wanted) || wanted.includes(plain(g.name)));
  if (found) return found;
  const shared = groups.filter((g) => g.kind === 'shared');
  if (shared.length === 1 && /family|house|home|everyone|all|us/.test(wanted)) return shared[0]!;
  throw new ToolError(`There is no group called "${name}". Their groups: ${groups.map((g) => g.name).join(', ')}.`);
}

/** Everyone by that name, one for each group they're in. Empty for "me" means the person asking. */
export function findMembers(members: Member[], name: string): Member[] {
  const wanted = plain(name);
  if (ME.has(wanted)) return members.filter((m) => m.isYou);
  const exact = members.filter((m) => plain(m.name) === wanted);
  if (exact.length > 0) return exact;
  // "Kiddo's" or "papa ji" for Kiddo and Papa.
  return members.filter((m) => plain(m.name).split(' ').some((part) => part.length > 2 && wanted.split(' ').some((word) => word === part || word === `${part}s`)));
}

/** Someone they named who isn't in any of their groups: said in words for the person, with who is. */
export function whoIs(name: string, members: Member[]): string {
  const others = [...new Set(members.filter((m) => !m.isYou).map((m) => m.name))];
  return others.length > 0
    ? `I don't know who "${name}" is. The people here are ${others.join(', ')}. Who do you mean?`
    : `I don't know who "${name}" is, because you're the only one here so far. You can add people on Family. Should it be for you?`;
}
