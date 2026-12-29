# Changelog

## Version 107 - 2026-12-29

Finding files with @ is quick in very large folders, and easier to read on a phone.

- Sessions: typing @ in the message box no longer stutters in folders with tens of thousands of files, even after you pick a folder with a long path.
- Sessions: the @ list fills in by itself as soon as the files have loaded, for example right after you open a session. You no longer have to type another letter.
- Sessions: each file in the @ list shows its name on one line and its folder below, so the name no longer gets cut off on a phone.
- Sessions: search on the session's files page is faster in large folders too.

## Version 106 - 2026-12-29

Finding files with @ no longer lists what is inside node_modules.

- Sessions: typing @ in the message box, or searching on the session's files page, skips node_modules folders, so your own files are no longer crowded out in folders that hold a lot of packages.
- Sessions: a session whose folder is only that large because of node_modules no longer drops its connection, and does not have to be restarted.

## Version 105 - 2026-12-29

In a phone browser, the session list stays where you left it.

- Sessions: going back from a session, with the back button or a swipe, returns to the same place in the list instead of the top. This works in every tab of the list.
- Sessions: archiving a session from its page or its info page keeps your place too. The rows below it move up by one.

## Version 104 - 2026-12-22

Claude sessions still on Opus 5.5 or Sonnet 5 move to Opus 5.6 and Sonnet 5.6.

- Sessions: a Claude session on Opus 5.5 or Sonnet 5 runs on Opus 5.6 or Sonnet 5.6 from its next message, with the same context size and reasoning level. Cursor sessions keep their own model.
- New, resumed and copied Claude sessions move too, so a last choice of Opus 5.5 now starts on Opus 5.6.
- Models: the model button by the message box shows the name again for sessions on a Claude model the picker no longer lists.
- Cursor: resuming a session that uses the default model no longer gives it a Claude model.

## Version 103 - 2026-12-22

Claude Opus 5.6 and Sonnet 5.6 replace Opus 5.5 and Sonnet 5 in the Claude model picker.

- Models: choose Claude Opus 5.6 or Claude Sonnet 5.6, each with standard or 1M context and any of the five reasoning levels, from Low through Max.
- New Claude sessions, and sessions copied to Claude, now start on Claude Opus 5.6 (1M). Existing sessions keep their selected model.

## Version 102 - 2026-12-16

AI sessions reach your devices through happy ssh instead of a separate device tool.

- Devices: the AI runs commands on a target device with `happy ssh "<device>" -- '<command>'` and copies files with `happy device push`, so long jobs get a 300-second default timeout and can stream their output.
- Devices: the device_exec and device_list tools are gone from sessions; running `happy ssh` with no arguments lists every device with its online state.

## Version 101 - 2026-12-14

GPT-6.3 Astra replaces GPT-6 Astra in the Codex model picker.

- Models: choose GPT-6.3 Astra with any of the five reasoning levels, from Low through Max. Sol, Terra and Luna are unchanged.
- Existing sessions keep their selected model; choosing Astra explicitly switches to GPT-6.3 Astra. Devices running Codex should upgrade to version 0.177.4, which was verified with GPT-6.3 Astra.

## Version 100 - 2026-12-10

Permission modes are down to two, and neither asks for approval.

- Sessions: the permission mode menu, Shift+Tab, new sessions and profile defaults offer only Privileged and YOLO for Claude (Safe YOLO and YOLO for Codex and Gemini). Default, Accept Edits, Plan and Read Only are gone.
- Sessions that were on a removed mode now run as Privileged (YOLO for Codex, Gemini and Cursor), and so do messages sent from shared sessions and public share links.
- Permission prompts no longer offer "Yes, allow all edits", which used to switch the session into Accept Edits.

## Version 99 - 2026-12-10

Links in AI replies show their address again.

- Sessions: when the AI gives you a link, it now writes a short title followed by the full address, so you can see where it goes and copy it, instead of a clickable title that hides the address. If you or the project ask for a particular link style, that still wins.

## Version 98 - 2026-12-09

Session outputs lists that came out incomplete are rebuilt.

- Session outputs: a browser tab still running an older version could replace a session's list with a shorter one, so prototypes from later in the conversation went missing. Lists are now rebuilt once and kept where older versions can't change them, and a list saved by a different version is never overwritten.
- If a tab has been open since before an update, refresh it so it stops using the old list.

## Version 97 - 2026-12-09

Session outputs lists now get completed even if you move on to another session.

- Session outputs: the second, background part of building a list (the large messages) now saves its progress in small steps, so switching sessions no longer throws it away and makes it start over.
- On a computer, sessions you opened whose list isn't complete yet are finished in the background, one at a time, while the session you're looking at has nothing left to load. Earlier prototypes then show up in the list without scrolling the chat back to them.

## Version 96 - 2026-12-09

Session outputs no longer miss prototypes from earlier in a conversation.

- Session outputs: 1.3.76 skipped large messages to scan faster, which also dropped links that came in the same message as a long command, and every inline preview page. The list now scans the small messages first, so most entries still show up quickly, then reads the large ones in the background and adds what they contain. Lists built by the previous version are completed the same way the next time they are opened.

## Version 95 - 2026-12-09

Building the session outputs list downloads far less and no longer slows down other sessions.

- Session outputs: the first scan of a long session now skips the large messages (file contents, command output) that never contain links or file names, typically cutting the download to about a fifth.
- Session outputs: leaving a session stops its background scan right away, so it no longer keeps downloading while you work in another session.

## Version 94 - 2026-12-09

Fixes for the instant session outputs list.

- Session outputs: sessions whose last message was a turn-end record (common with Codex) skipped building the list, so it showed only recent entries; they are now scanned like any other.
- Session outputs: while the list is being built, the newest entries appear as soon as their part of the history arrives, and the list no longer briefly says it is empty before loading starts.

## Version 93 - 2026-12-09

The session outputs list now opens instantly, even for very long sessions.

- Session outputs: the list is built once per session and saved (encrypted) with your account, so it opens straight away on any device; only messages added since then are checked. Long conversations no longer have to be downloaded in full each time the list is opened.
- On a computer the list is built in the background as soon as you open a session, so it is usually ready before you click. Phones don't do this, to save mobile data; they use the list already built on a computer, or build it when you open it.
- Locate and opening a preview now work for entries from early in a long conversation: the chat loads back to that point first.

## Version 92 - 2026-12-09

The session outputs list now remembers the tab you picked last.

- Session outputs: the list opens on the tab you chose last time, in any session, until you pick another. Until then it opens on Prototypes. If the remembered tab has nothing in the current session, the list shows Prototypes (or All) instead of an empty page, and keeps your choice for next time. The choice is kept per device.

## Version 91 - 2026-12-09

The session outputs list now opens on prototypes.

- Session outputs: opening the list shows the Prototypes tab first instead of All. Sessions without any prototype still open on All, and a tab you pick stays selected until the list is closed.

## Version 90 - 2026-12-08

Entries in the session outputs list can now be renamed or removed, and the list fills in faster.

- Session outputs: right-click an entry on a computer, or long-press it on a phone, to open it, jump to it in the chat, copy its link or path, rename it, or remove it from the list. Renames and removals are kept with the session, so every device shows the same list. Removing an entry only hides it here; the page or file itself is not deleted. Clearing a name brings back the automatic title.
- Session outputs: opening the list on a long session now loads earlier messages in far fewer, larger requests, so entries from the start of the conversation appear much sooner.
- The header button now shows a folder, instead of an icon that looked like "copy".

## Version 89 - 2026-12-08

Sessions now have a list of everything the AI produced in them: prototypes, reports and links, each with its title.

- Sessions: a new header button opens "Session outputs", listing every preview page, document and link the AI produced in this session, newest first. On a computer it opens in the right-hand panel; on a phone as its own page. Tap an entry to open it, or "Locate" to scroll the chat to where it first appeared. A link posted several times with ?v=1, ?v=2… is one entry marked with its version count.
- Titles come from the page or document itself, read on the session's device; when the device is offline the path is shown instead. Opening the list loads the session's earlier messages so nothing from the start is missed.
- The AI is now asked to write links as titled Markdown links, so new links carry a readable name.

## Version 88 - 2026-11-23

The new session screen now offers the skills from the device's newest session.

- New session: the / and $ list comes from the newest session of the same AI on that device instead of an older one in the same folder, so plugins and skills installed since then show up once any new session has started there.

## Version 87 - 2026-11-23

Slash commands and skills now work on the new session screen, and the slash list shows all of them.

- New session: typing / or $ in the first message lists the skills and commands of that device, borrowed from the latest session of the same AI there (one in the same folder first). Commands that only act on a running conversation, like /clear, are left out.
- Sessions: the slash list now offers every matching command and skill instead of only the first five. Scroll to see the rest; with the arrow keys the list follows the selected row.

## Version 86 - 2026-11-22

Copied and resumed sessions start in YOLO, and so do sessions someone shares with you.

- Sessions: Copy Session, Copy Session to Claude, Codex or Cursor, copying from a message, and Resume Session all start the new session in YOLO (Yolo for Claude) instead of carrying over the original session's permission mode.
- Sharing: in a session shared with you, your messages go out in YOLO until you pick a permission mode yourself, so they no longer switch the owner's session back to Default and leave it waiting on approvals. Changing the model or fast mode there keeps your permission mode.

## Version 85 - 2026-11-22

A session's terminal now opens even when that session's process can't start one.

- Terminal: when a session reports that node-pty isn't available, the terminal opens through the device's background service instead, in the session's folder, so sessions started before a fix keep working without a restart. The error only shows if the device can't open a terminal either.
- CLI 0.6.70: a session that once failed to load node-pty tries again the next time a terminal is opened, so reinstalling with build tools fixes terminals in sessions that are already running.

## Version 84 - 2026-11-22

Copying a session now starts it on a set model: Claude Opus 5.5 for Claude, GPT-6.1 Sol for Codex.

- Sessions: Copy Session to Claude starts on Claude Opus 5.5 with the 1M context, the same model a new Claude session starts on, instead of whatever Claude Code on that device defaults to. Copy Session to Codex starts on GPT-6.1 Sol with high reasoning effort instead of GPT-6.1 Terra. A session that already had a model chosen keeps it.

## Version 83 - 2026-11-19

Messages you send in a session now show when you sent them.

- Sessions: each of your messages has its send time under it, in small grey text. Today's show just the time, earlier days add the date, and earlier years add the year. The format follows the app's language.

## Version 82 - 2026-11-19

The sidebar's bug list can be narrowed to one project, and every bug shows which project it belongs to.

- Bugs: under the search box in the sidebar's bug list, a Project button narrows the list to one project, or to the bugs without one. New Bug starts on the project you narrowed to.
- Bugs: each bug in the sidebar list carries a tag with its project, and a bug's detail view names its project next to its status, on the shared bug board too.

## Version 81 - 2026-11-19

Bugs filed from the sidebar can be given a project too.

- Bugs: New Bug in the sidebar's bug list now has the same project picker as the bug board, starting on the project with the most recent activity. Each bug in the list shows its project, and Change Project is in a bug's footer.

## Version 80 - 2026-11-19

The bug board splits bugs by project, and its list scrolls on its own.

- Bugs: each bug can belong to a project, such as TTPOS or lite-pos. The board shows one project at a time, with a tab per project above the status filters, and opens on the one you last looked at. Pick the project when filing a new bug, or move a bug with Change Project on its detail page. Existing bugs start under No project. A search still looks through every project and names the project on each result.
- Bugs: on a wide screen, the title, filters, search box and New Bug button stay in place while the bug list scrolls beneath them.

## Version 79 - 2026-11-18

Images you attach to a Cursor session now show as thumbnails, and Cursor's list gains Gemini 4 and Claude Fable 5.2.

- Sessions: an image attached as a file now appears as a thumbnail above the message box. Tap it to see it full size, or use its corner button to remove it. It is still sent as a file.
- Models: Cursor's list now offers Gemini 4 Carbon and Gemini 4 Hydrogen in place of Gemini 3.8 Flash, plus Claude Fable 5.2. Cursor does not promise zero data retention for Fable 5.2. Sessions set to Gemini 3.8 or 3.7 Flash move to Gemini 4 Hydrogen with your next message.

## Version 78 - 2026-11-18

Pasting an image works in Cursor sessions, and Cursor's model list is up to date.

- Sessions: pasting an image into a Cursor session did nothing. It now arrives as a file attachment, the same way picking or dropping an image does, and Cursor reads it from there. In other sessions, an image pasted after the image limit is reached is attached as a file too instead of being lost.
- Models: Cursor's list now offers Claude Opus 5.5, Grok 4.7 and Gemini 3.8 Flash in place of the older Claude Opus 5 Thinking, Grok 4.6 and Gemini 3.7 Flash. Claude Sonnet 5 is gone from the list. Sessions set to a replaced model move to its successor with your next message.

## Version 77 - 2026-11-17

The key list in the resource center stays tidy as it grows.

- Resources: keys are listed by what they are for (cloud and domains, servers, code and publishing, mail, sign-in, other), and a row of tabs above the list shows one group alone. The groups come from each key's type, so there is nothing to file by hand; with keys of a single type, neither tabs nor group names appear.
- Resources: a row is one line, the key's name. A second line appears only on a key whose commands were narrowed down, instead of "any command" on every row, and the dot at the end of each row is gone. Keys of the "other" type show the first character of their name instead of all sharing one key icon.
- Resources: a long list scrolls inside its own card and the key you opened stays in view beside it, where both used to scroll away together. The "Paste a key" box under the list is gone; "Add key" at the top right does the same.

## Version 76 - 2026-11-17

Talking into the message box through a phone keyboard's voice input no longer drops the page into an error screen.

- Sessions: a phone keyboard's voice input (WeChat's, for one) rewrites the text dozens of times in a row as it hears more, and after some talking the page switched to a black "Something went wrong" screen. Every edit saved the draft into the app's shared state, which redrew the session list behind the chat, and left one more redraw of the message box queued; a long enough burst crossed React's limit on updates in a row. Each edit now costs a single redraw. Drafts are still saved when you pause and when you leave the session.

## Version 75 - 2026-11-17

Sessions on a machine that went quiet now wait a day, not three hours, before moving to the archived tab.

- Sessions: a session whose machine lost its connection, stalled under load or went to sleep now stays in the active tab for up to 24 hours instead of three, so one left overnight is still there in the morning and carries on by itself once the machine reconnects. Sessions you end yourself still archive right away.

## Version 74 - 2026-11-16

Codex and Gemini sessions now hear when Happy's instructions change, too.

- Sessions: Codex and Gemini only read Happy's instructions (devices, credentials) from their first message, and the updates Happy sends with your next message went to Claude sessions only. A Codex session kept following instructions that had since changed, such as the old wording about credentials. Every kind of session now gets the current instructions with your next message; the chat still shows only what you typed.

## Version 73 - 2026-11-16

Agents keep using the credentials your machine already has.

- Sessions: what Happy tells agents about the resource center made some read it as the only way to use credentials, and refuse tools already set up on the machine. Agents are now told that logged-in CLIs, your own tools and config files are used as before; the resource center is one more place for credentials, and asking for a key is only an option when nothing else covers the task. Running sessions get this with your next message.

## Version 72 - 2026-11-16

Keys you made before now run any command too, without you allowing them one by one.

- Resources: keys made before keys started open only ran the commands they listed, so agents kept stopping to ask. Opening Happy once now switches each of them to "Any command" (their deny lists still apply), once per account. Turn "Any command" off on a key to go back to its old list; it stays off.

## Version 71 - 2026-11-16

You can now see the secrets you stored, so a forgotten password is never lost.

- Resources: a key's page has a "Show secrets" button next to "Rotate". It lists every secret the key holds, such as passwords, tokens, private keys and service account JSON, each with a copy button. They are shown only on your device; agents still never see them.

## Version 70 - 2026-11-16

Keys no longer stop ordinary commands: every new key starts open.

- Resources: a new key of any type runs any command except the ones on its deny list, so agents no longer wait for you to allow each new command. Risky operations start on that list: deleting Cloudflare deployments or DNS records, unpublishing npm packages, changing Google Analytics settings and force pushes. Server logins already worked this way.
- Resources: on an open key, the key page shows "Any command" with what is still denied right below it, instead of toggles that no longer matter. Turn "Any command" off to go back to allowing commands one by one.
- Commands that read a secret directly stay blocked on every key.

## Version 69 - 2026-11-16

"Continue with Google / Apple / Facebook" credentials now have a home in the resource center.

- Resources: three new types, Google sign-in, Apple sign-in and Facebook sign-in. Every field says where to find it in the provider's console; the secrets (Google client secret, Apple .p8 key, Facebook app secret and client token) are stored encrypted, and the Apple .p8 key keeps its line breaks.
- Resources: an agent checks whether the credentials work with `happy oauth check`, which asks Google, Apple or Facebook directly and prints no token. A local backend started through the key gets the IDs and secrets as environment variables without the agent seeing them. This needs CLI 0.6.67 on the device.

## Version 68 - 2026-11-16

Google Analytics can now be used from a session, with a Google service account key.

- Resources: a new Google service account type. Paste the JSON key you downloaded from Google Cloud and it is recognised; the form shows the service account's address to add under your GA property's Access management, and takes an optional default property ID.
- Resources: agents read reports and realtime data, and view GA settings, with `happy ga`; changing GA settings is a separate permission, off until you turn it on. The JSON key reaches commands only as a private temporary file that is deleted afterwards, and the private key is masked in any output. This needs CLI 0.6.66 on the device.

## Version 67 - 2026-11-16

Mailboxes now have their own key type, and agents can send mail with them.

- Resources: a new Email type. Pick your provider (Lark, Feishu, Tencent Exmail, Alibaba Mail, QQ Mail, NetEase 163 or Gmail) and its servers are filled in, so you only enter the address and the IMAP/SMTP password. Pasting the whole settings page from your mailbox fills in what it can.
- Resources: an agent sends mail through the key with `happy mail send`, and `happy mail check` tests the login; the password never reaches the agent. This needs CLI 0.6.65 on the device.
- Resources: mail settings show under plain names such as "Email address" and "IMAP/SMTP password", on the key page and on the agent's draft cards.

## Version 66 - 2026-11-16

Sessions that were already open when a device's CLI was upgraded are no longer told about key tools they do not have yet.

- Resources: whether an agent can draft keys now depends on the CLI its own session started with, not the CLI the device has since been upgraded to; the session picks the tools up once it restarts.

## Version 65 - 2026-11-16

Agents can now add, change and delete your keys, and nothing changes until you confirm.

- Resources: paste a service's settings into a session and the agent drafts the key itself; it can also change a key's allowed commands, devices, variables or secret, or delete a key. Each draft appears in the session as a card: a new key with everything it will hold, a change with only what is added or removed, a delete with what goes. Nothing is saved until you tap the card, and the agent is told when you do.
- Resources: values the agent did not have, such as a password you did not give it, are filled in right on the card and never reach the agent.
- Resources: a draft that cannot be saved, for example one naming a device you do not have, says why and asks the agent to fix it in one tap.
- Resources: a server login can be used from several devices, like any other key.
- Agents get these abilities on devices running CLI 0.6.64 or later.

## Version 62 - 2026-11-13

Running sessions now also hear when you change which devices they can reach.

- Sessions: whenever anything Happy tells a session changes, such as the devices it targets or the keys it can use, the agent gets the current version with your next message, not only the keys. The chat still shows only what you typed.
- Sessions: a message sent the moment the app opens, before your keys have loaded, no longer tells the agent it has no keys.

## Version 61 - 2026-11-13

Sessions that were already running now learn about your keys too.

- Sessions: a long-running session kept the instructions it started with, so it never heard about keys added later. When the keys a session can use change, Happy now passes the details to the agent along with your next message; the chat still shows only what you typed, and new sessions get them from the start as before.
- Sessions: copying one of your messages copies what is shown, not anything Happy attached for the agent.

## Version 60 - 2026-11-12

The resource center's tabs now line up with what is under them.

- Resources: the tabs, the key list with a key's page, the usage log and the device list share one centred column, so the tabs no longer float at the edge of a wide window. The key list and the selected key are two cards that scroll together.

## Version 59 - 2026-11-12

Adding a key is now just pasting it, and refused commands or missing keys are handled right in the session.

- Resources: paste a secret and Happy recognises GitHub and npm tokens, Alibaba Cloud AccessKeys, private keys and user@host addresses; anything else asks you to pick the type. Only the fields that type still needs are asked, and every device can use the key unless you narrow it.
- Resources: keys are listed on the left with the selected key on the right. Its page says what to tell the agent, shows what it may run as tags you tap on or off, what must not be touched, and its recent use; the command name, devices, denied commands and secrets sit under Advanced.
- Resources: the usage log and the device list are tabs at the top.
- Sessions: when a command is refused because the key does not allow it, the card offers "Allow from now on", which adds the rule and asks the agent to run it again.
- Sessions: when the agent needs a key you have not added, it asks for one and the card offers a button to paste it; once saved, the agent is told to carry on.

## Version 58 - 2026-11-12

The Resource center now opens on your keys instead of the full device list.

- Resources: the page shows three devices with a "more" row, then your keys, then the latest usage. Adding devices, MCP shares and the full device list move to Devices › All.
- Resources: "Add key" sits at the top right. Each key shows its name in commands, what it covers and how many commands it allows or denies, plus how many devices have it and when it was last used.
- Resources: adding or editing a key is one form: pick the type, type the values in place, add or remove allowed and denied commands as tags, and tick devices.
- Resources: allowed and denied commands can be added or removed straight from a key's page, and what must not be touched is marked in red.
- Resources: usage entries show which session ran the command and open it in one tap. The full log can be filtered by refused commands or by key.

## Version 57 - 2026-11-12

The Devices page becomes the Resource center: store keys such as a Cloudflare token or a server login, and agents can use them without ever seeing them.

- Resources: add a key (Cloudflare, Alibaba Cloud DNS, GitHub, npm, server login, or any key/value), pick which devices may use it, and say what it covers and what must not be touched. Secrets are encrypted per device and never shown again, not even to you; you can only replace them.
- Resources: each key has an allow list and a deny list of commands. Common key types come with sensible defaults, and a command that reads the secret itself is always refused.
- Resources: agents run `happy run <key> -- <command>` in their own shell. The secret is injected into that one command and masked as **** in its output; sessions know which keys their machine can use. You can use the same command in a terminal.
- Resources: every use is logged, refused ones too. A refused command that is simply not on the allow list can be allowed in one tap from the log.
- Sessions: a shell command that uses a key shows the key's name next to it.
- Requires Happy CLI 0.6.63 or later on the device.

## Version 56 - 2026-11-12

Sessions working on the same branch now carry the same number.

- Sessions: with "Merge worktree groups" on, sessions that share a worktree get a small numbered badge in the top-right corner of their row — the same number and colour for every session on that branch, so you can tell at a glance which ones belong together. A session alone on its branch gets no badge.
- Sessions: rows grow to fit a two-line title plus the branch line instead of cutting it off.

## Version 55 - 2026-11-12

Session titles in merged worktree groups get their full width back.

- Sessions: the branch name now sits on its own line under the title instead of squeezing it.
- Sessions: branches Happy named after the random workspace folder (such as happy/keen-island-nkw7) are no longer shown; only real task branches like bug-412-member-login-guest-fail appear.

## Version 54 - 2026-11-12

Merged worktree groups now keep each task recognisable.

- Sessions: with "Merge worktree groups" on, sessions Happy created on a new branch join the group of the repository they came from — a task spanning ttpos-flutter and ttpos-server-go joins the ttpos group — instead of all landing together under ~/.happy/workspaces.
- Sessions: each of those rows shows its branch name after the title, so tasks in the same group are easy to tell apart.
- Sessions: ordinary folders are no longer merged with their neighbours; a session in /workspace/happy-wfs no longer shares a group with one in /workspace/AVTools.

## Version 53 - 2026-11-11

Claude Fable 5.2 replaces Fable 5.1 in the Claude model picker.

- Models: Claude Fable 5.2 and Claude Fable 5.2 (1M) take the places of the two Fable 5.1 options. Fable 5.2 is Anthropic's newest Fable model and costs less per token than Fable 5.1.
- Models: reasoning still goes from low up to max, and fast mode works as before.
- Models: sessions already set to Fable 5.1 keep working unchanged — the options just no longer show in the picker.

## Version 52 - 2026-10-30

GPT-6.1 Terra and GPT-6 Luna replace the 5.6 Terra and Luna in the Codex model picker.

- Models: GPT-6.1 Terra takes the place of GPT-5.6 Terra. OpenAI released it on October 26 for everyday work and computer use, at half the price of GPT-5.6 Terra and more than three times as fast as GPT-6.1 Sol.
- Models: GPT-6 Luna takes the place of GPT-5.6 Luna as the fast, low-cost choice.
- Models: both offer reasoning from low up to max; the 5.6 models stopped at xhigh.
- Models: copying a session to Codex now starts it on GPT-6.1 Terra (High). Sessions already set to GPT-5.6 Terra or Luna keep working unchanged — the options just no longer show in the picker.

## Version 51 - 2026-10-29

Going back to a session you already opened shows it at once again.

- Sessions: a session you had open no longer drops its messages when new ones arrive while you are elsewhere, which left a spinner when you came back. It now shows what you saw before right away and adds only what arrived in between. Only after a very long absence (hundreds of new messages) does it start again from your saved copy and the latest messages.

## Version 50 - 2026-10-29

Happy in the browser downloads only the conversations you are looking at.

- Sessions: the browser now receives the full text of new messages only for the session on screen; for every other session it learns just that something new arrived. With several agents running, that is most of what the browser used to download, so the terminal and the page stay responsive on slow connections. The session list's states — working, needs approval, finished and unread — update live as before.
- Sessions: opening a session you have not looked at for a while loads its latest messages when you open it.
- Voice: while a voice conversation is running, the browser follows every session in full again, so it can still tell you when another session finishes.

## Version 49 - 2026-10-28

Busy sessions no longer keep the app asking the server for nothing.

- Sessions: each burst of output from a running session used to make the app ask the server again for that session's messages and queued messages — hundreds of requests a minute with several agents running, nearly all of them empty. Messages still arrive live, a missed one is still fetched, and queued messages still update as they are sent.

## Version 48 - 2026-10-28

Happy in the browser sends about half as many requests while you work.

- Sessions: a session someone shared with you no longer makes Happy refetch your session list for every batch of messages it receives — those fetches never contained it and came back empty, several times a second while it was busy.
- Web: the browser now remembers for two hours that it may call the server, instead of asking again before every request.

## Version 47 - 2026-10-28

Reloading Happy, or coming back to it, downloads far less.

- Sessions: opening or reloading the web app no longer downloads the whole session list again after showing the one it kept — it only fetches what changed, which is usually nothing.
- Sessions: sessions that are simply running no longer count as changed every half minute, so the list's refresh when you switch back to Happy stays small instead of resending every live session.
- Sessions: reconnecting no longer asks the server about queued messages for every session in the list, only for the ones you have open — a page load sends a few dozen requests instead of several hundred.

## Version 46 - 2026-10-28

Happy has a faster address for use from mainland China.

- Web: opening Happy at cn-happy.weifashi.cn connects to the server through a relay in Hong Kong instead of through Cloudflare's European nodes — requests and live updates arrive several times faster from mainland China. Sign in once at the new address; happy.zonease.org keeps working as before.

## Version 45 - 2026-10-28

Reloading Happy in the browser shows your sessions and bugs much sooner.

- Sessions: the browser keeps your session list between visits, so after a reload it appears at once and only what changed is fetched; sessions deleted in the meantime are removed as soon as the server confirms it. The first load after this update still takes the usual time.
- Bugs: the pending tab no longer waits for the session list — bugs and GitHub issues show while sessions are still loading, and the other tabs show their buttons with a spinner in place of the list.

## Version 44 - 2026-10-28

The bug comment box starts small and grows as you type.

- Bugs: the comment box on the web opens at a single line instead of a tall empty panel, grows with what you write, and keeps its text off the edges.

## Version 43 - 2026-10-28

Bug comments can carry screenshots in the text, and Claude can post them.

- Bugs: the comment box on the web is now the same editor as the bug description — paste or drop a screenshot and it sits in the comment where you put it, instead of as a thumbnail under the text.
- Bugs: comments with screenshots show them in place on every device, the same way the description does.
- Bugs: Claude, Codex and Gemini sessions can comment on a bug, with screenshots — a retest result goes in the comments instead of being appended to the description, so everyone following the bug is notified.
- Bugs: Feishu comment notifications list a link to each screenshot in the comment, and no longer show the raw image placeholders.

## Version 42 - 2026-10-22

Creating a worktree for a large repository no longer fails half-way through.

- Workspaces: creating a worktree used to give `git worktree add` 30 seconds before the machine cut it off, which a repository with ten thousand files could not meet on a busy disk, so the workspace was rolled back with "Updating files: 53%" in the error. The checkout now gets up to ten minutes, and cleaning up a failed one gets five.

## Version 41 - 2026-10-22

Sessions no longer drop into the archived tab just because a machine went quiet for a while.

- Sessions: a session whose machine lost its connection, or stalled under load, now stays in the active tab for up to three hours instead of ten minutes, and comes back on its own once the machine reconnects. Sessions you end yourself still archive right away.
- Sessions: archiving a session whose process is already gone now tells the server, so it stays archived instead of reappearing a moment later.
- Sessions: after the daemon on a machine restarts, sessions whose process died with it are resumed automatically into a new session with the same title; the old one is archived. Sessions still running are picked up as they are.

## Version 40 - 2026-10-20

The order you drag sessions into now stays, even after you open them.

- Sessions: a session you dragged to a new place no longer jumps back when you open it, rename it, or mark it — anything that saved the session used to quietly drop its new position.
- Sessions: Cursor sessions keep their link to the Cursor conversation when the app saves them; it used to be lost the same way.
- Reload Happy on your other devices and browser tabs, so an older copy left open there can't undo the new order.

## Version 39 - 2026-10-20

A dragged session stays where you put it once the new order is saved.

- Sessions: after you drag a session to a new place, the order now sticks as soon as the save goes through, instead of slipping back to where it was.

## Version 38 - 2026-10-20

Dragged sessions stay where you drop them on iPhone.

- Sessions: on iPhone, a session you long-press and drag to a new spot no longer jumps back to where it started when you let go.
- Sessions: if a drag gets interrupted partway, the session now stays where it had got to instead of snapping back.

## Version 37 - 2026-10-19

Put the sessions in each group in the order you want.

- Sessions: long-press a session on your phone and drag it up or down to move it within its group; on a computer, just drag it with the mouse. The new order is saved with the session, so your other devices show it too.
- Sessions: new sessions still appear at the top of their group, and sessions you never moved stay sorted newest first.
- Sessions: the awaiting-closure tab keeps listing sessions by when they were marked, so rows there can't be dragged.

## Version 36 - 2026-09-30

GPT-6.1 Sol joins the Codex model picker.

- Models: GPT-6.1 Sol replaces GPT-5.6 Sol in the Codex picker, right after GPT-6 Astra. OpenAI says it comes close to Astra on coding and agentic work at a fifth of the price, with a 1M-token context window and all five reasoning levels from low through max.
- Models: sessions already set to GPT-5.6 Sol keep working unchanged — the option just no longer shows in the picker.

## Version 35 - 2026-09-29

The awaiting-closure tab looks like the rest of your sessions again.

- Sessions: rows in the awaiting-closure tab no longer sit on a purple background. Every session in that tab is marked, so the tint said nothing — and it hid the blue "unread" and green "pending review" colours underneath. Those now show through, so you can spot which marked session has a fresh result waiting.

## Version 34 - 2026-09-23

Two new Claude models in the picker.

- Models: Claude Opus 5.5 replaces Claude Opus 5 at the top of the Claude picker, and Claude Sonnet 5 replaces Claude Opus 4.8. Both offer all five reasoning levels, from low through max.
- Models: new Claude sessions now start on Claude Opus 5.5 (1M) by default.
- Models: sessions already pinned to Claude Opus 5 or Claude Opus 4.8 keep working unchanged — those options just no longer show in the picker.

## Version 33 - 2026-09-22

Worktree sessions stop failing with "branch already exists".

- Worktrees: picking the same repository twice — once from your saved repositories and once through "Add directory…" — used to put it in the list twice, and creating the workspace then failed outright because both copies wanted the same branch. The picker now recognises it as one repository either way, and creating a workspace ignores any duplicate that slips through.

## Version 32 - 2026-09-15

Write your own first message for bug fix sessions.

- Bugs: Settings → Features has a new Bug section where you can edit the message sent when you start fixing a bug. Use variables for the bug number, title, reporter, description, screenshots and comments. Leave it blank to keep the default, which is unchanged.
- Bugs: the template syncs with your account, so every device starts fixes the same way.

## Version 31 - 2026-09-14

No more "exceeded the quota" errors on the web app.

- Storage: changing a setting or picking a directory could fail with a "Failed to execute 'setItem' on 'Storage'" error once the browser's storage filled up, and the setting you changed could be lost without reaching the server. Writes now make room by dropping the oldest cached conversations and carry on.
- Storage: the web app also keeps fewer conversations cached, so it stops filling browser storage in the first place. Conversations that get dropped simply reload when you open them.

## Version 30 - 2026-09-09

Long sessions open fast instead of quietly downloading their whole history.

- Sessions: opening a chat now loads the newest 50 messages and stops there. Scroll to the top and it fetches the next 50. Previously it pulled the entire conversation in the background, which made long sessions slow to settle.
- Sessions: the message navigator on the right now covers what's loaded and grows as you scroll up, rather than mapping the whole conversation from the start.

## Version 29 - 2026-09-09

Creating a worktree no longer fails with "branch already exists".

- Worktrees: generated branch names now carry a short random suffix (`wise-forest-k3f9` instead of `wise-forest`), so they stop colliding once you have a few dozen worktrees. Multi-repo workspaces were hit hardest — one collision rolled back the whole workspace.

## Version 28 - 2026-09-05

GPT-6 Astra joins the Codex model picker.

- Models: the Codex picker now leads with GPT-6 Astra, OpenAI's most capable model, with a 1M-token context window and all five reasoning levels from low through max.
- Models: GPT-5.5 no longer shows in the picker. Sessions already set to it keep working unchanged.

## Version 27 - 2026-09-02

Claude Fable 5.1 lands in the model picker.

- Models: the Claude picker now offers Claude Fable 5.1 and Claude Fable 5.1 (1M) as the latest Fable, taking the top spots that Fable 5 held. All reasoning levels (low through max) and fast mode work the same as before.
- Models: sessions already set to Claude Fable 5 keep working unchanged — the option just no longer shows in the picker.

## Version 26 - 2026-08-24

Read a whole bug — comments and all — without leaving the chat.

- Bugs: ask "what's the story on BUG-236?" and the agent reads it back in full: the report, its screenshots, every comment, and how it moved from pending to closed and who moved it.
- Bugs: reading a bug doesn't ask for approval either. Only filing, editing and deleting do.
- Bugs: when the agent rewrites a description it now keeps the screenshots where you put them, instead of pushing them to the bottom.

## Version 25 - 2026-08-24

Ask what's on the bug board without leaving the chat.

- Bugs: ask "what bugs are open?" or "find the one about stock counts" and the agent reads the board back to you — number, status, title, who filed it and how many screenshots it has. Filter by status, or search by number, title, description, author or state.
- Bugs: reading the board doesn't ask for approval, since it only looks. Filing, editing and deleting still do.

## Version 24 - 2026-08-24

Screenshots can be added to a bug after it was filed.

- Bugs: say "add this screenshot to BUG-236" and the agent attaches it without touching the description. Editing the text and adding images can also happen in one go.
- Bugs: added images join the ones already on the bug rather than replacing them, and the ten-image limit counts everything already there.

## Version 23 - 2026-08-24

Bugs filed from a session can carry screenshots, and can be fixed up or dropped without leaving the chat.

- Bugs: attach screenshots when filing — point the agent at images on the machine and they land on the bug. JPEG and PNG, up to 10 per bug. If one image can't be read the bug is still filed, and the agent tells you which one was left out.
- Bugs: say "fix the description on BUG-236" and the agent rewrites it; say "delete BUG-236" and it goes off the board. Refer to a bug however you normally would — "BUG-236", "#236" or just the number.
- Bugs: deleting asks for your approval first, and the report is hidden rather than destroyed.

## Version 22 - 2026-08-24

Ask the agent to file a bug and it files one.

- Bugs: say "file a bug about this" in any session and the agent writes it up from the conversation — what broke, what you expected, how to reproduce — and files it to your bug board. It lands as a normal pending bug, so comments, status and sharing all work as usual.
- Bugs: works in Claude, Codex, Gemini and Cursor sessions. Filing asks for your approval first, since it writes to your account.

## Version 21 - 2026-08-21

Attach twice as many images to a message.

- Chat: a single message now takes up to 20 images instead of 10 — the picker keeps going past the old cutoff, and the limit notice reads 20.

## Version 20 - 2026-08-18

Cursor sessions behave like the other agents now.

- Cursor: stop and archive actually work — the stop button had nothing listening, and archiving left the session heart-beating so it reappeared on the next refresh.
- Cursor: duplicate a session like any other; the copy gets its own branch of the conversation and the original is untouched.
- Cursor: it can use Happy's own tools (change title, preview HTML) the way Claude and Codex do.
- Cursor: the model you pick is the model that runs — the choice was being dropped, so every session quietly used Cursor's default.
- Cursor: commands like `git status` run again; they were being refused before reaching your approval.
- Cursor: tool cards show what the tool actually did instead of an empty label, reasoning no longer arrives as a column of fragments, and token usage is reported.
- Cursor: answering "don't ask about this tool again" is remembered, and a session in YOLO mode stops asking, matching its own badge.

## Version 19 - 2026-08-18

Cursor tool calls now ask before they run, and Cursor is picked the same way as every other agent.

- Cursor: every tool call — reading, writing, running a command — waits for your approval on the phone before it happens. Denying one also blocks the agent's attempts to route around it.
- Cursor: pick it from the AI backend list on the new-session screen, exactly like Claude, Codex and Gemini, instead of hunting for a separate control.

## Version 18 - 2026-08-17

Cursor joins Claude, Codex and Gemini as an agent you can drive from your phone.

- Cursor: run `happy cursor` on your machine to start a session backed by the Cursor CLI — its thinking, tool calls, file edits and token usage stream to the app like any other agent.
- Cursor: start one straight from the new-session screen — Cursor joins the agent picker, and the app checks whether `cursor-agent` is installed on the target machine before you commit to it.
- Cursor: sessions are labelled Cursor rather than falling back to Claude, and the model picker offers Cursor's own line-up (Auto, Composer 2.5, plus a flagship from each vendor it fronts).
- Note: tool approval is not wired for Cursor yet, so those sessions run with the permissions your local Cursor install grants.

## Version 17 - 2026-08-17

Long sessions load their whole history on their own.

- Chat: after a session opens, the rest of its history is pulled in the background page by page, so scrolling up no longer stops at the newest hundred messages.
- Chat: the on-device cache now keeps the backfilled history and remembers how far back it reaches, so reopening a session shows the whole conversation at once instead of pulling it again.
- Message rail: ticks now compress to fit the window instead of being capped at 80, so a fully loaded conversation shows its whole shape.

## Version 16 - 2026-08-11

The inbox "Clear read" button now clears everything.

- Inbox: "Clear read" becomes "Clear all" and removes every update, not just the ones already seen. It also no longer hides itself when nothing has been read yet.

## Version 15 - 2026-08-11

Memories open instantly, and the inbox can be cleared with one tap.

- Memory: cache the memory list on device and render it immediately on open, revalidating in the background; the Active/Archived/All tabs now filter locally instead of refetching, and the memory screen, picker sheet, and injected-memories modal share one cache.
- Inbox: add a "Mark all read" action next to "Clear read" that clears every badge in a single request.

Sessions open instantly by rendering their last page from a local cache.

- Chat: cache the newest decrypted messages per session on device and render them immediately on open, while the network fetch merges over them in the background.

## Version 13 - 2026-07-25

Claude Opus 5 is available and is the new default for Claude sessions.

- Models: add Claude Opus 5 and Claude Opus 5 (1M) with all reasoning effort levels and fast mode; new Claude sessions default to Opus 5 (1M).

## Version 12 - 2026-07-17

Pin a message so the session goal stays visible after long conversations.

- Chat: pin any message to the top of the session from its context menu; the pinned goal floats under the header, expands on tap, and can be removed with one tap.

## Version 11 - 2026-07-05

Bug feedback is easier to review, edit, and validate from the shared board.

- Bug feedback: improve the shared desktop board with balanced two-column layout, compact detail headers and bug cards, no duplicate left-card actions, horizontal status filters, and cleaner status history.
- Bug editor: use a notes-style rich text editor for issue descriptions, support pasted screenshots inline, save only dirty edits, and open images from the editor preview.
- Bug details: align the modal surface with GitHub issue details, keep comments padded while simplifying the description area, and preserve screenshot natural width with a max-width constraint.
- Bug preview: render full-screen screenshot previews reliably on mobile web by using the browser image renderer with explicit viewport sizing.
- Notifications: add a separate Feishu webhook for collaboration @ notes, sending mentioned Happy usernames with a short note preview.
- Sharing: polish shared board settings and detail actions for status changes, comments, and repair sessions.

## Version 10 - 2026-07-03

Team sharing, company management, and repository-aware history browsing make collaboration smoother.

- Chat sharing: mention accepted friends directly with `@username`, confirm session sharing before sending, and grant edit access automatically.
- Companies: manage company membership, invite links, join flows, and role-aware member lists from Settings.
- Commits: when a session path is not a Git repository, surface nearby repositories so users can jump to the right history.
- Settings: add company routes across mobile and desktop layouts.

## Version 9 - 2026-07-03

GitHub permissions, chat uploads, and clean-repository file browsing are more predictable.

- GitHub: request writable project scope and tell users to reconnect GitHub when Project status updates need it.
- Chat uploads: allow up to 10 images in one message.
- Files: show a clean working tree state instead of listing every normal project file when a repository has no changes.

## Version 8 - 2026-04-24

OpenClaw renders rich AI content blocks, Claude Opus 4.7 and GPT-5.5 support, image upload quality, session title polish, and Claude 4.x compatibility fixes.

- OpenClaw: full rendering of thinking, tool use, and image content blocks from external AI machines
- Models: add Claude Opus 4.7 to available model list
- Models: add GPT-5.5 to available Codex model list with low/medium/high/xhigh reasoning levels
- Image uploads: raise max dimension to 1568px and skip redundant compression when originals are already within limits, preserving text sharpness in code and UI screenshots
- Session title: seed new sessions with the first user message instead of the project directory name, until an AI summary takes over
- Chat: make image file paths in assistant messages clickable, including temporary screenshot paths such as `/tmp/*.png`
- File viewer: preview image files such as JPG and PNG instead of opening their binary bytes as text
- Composer: add customizable AI shortcut prompts on web and mobile for task briefs, release checks, GitHub takeover, remote diagnosis, and evidence reports
- Codex: show local skills in composer autocomplete and insert them as `$skill` triggers
- Web: return to home screen after archiving a session instead of staying on the archived page
- Claude Opus 4.7: drop empty thinking blocks emitted by 4.x models that previously caused rendering glitches
- Slash commands: surface Claude Code's result text when a turn (e.g. unknown slash command) produces no assistant message, preventing blank mobile replies

## Version 7 - 2026-03-18

Orchestrator arrives — define multi-agent task DAGs and let Happy schedule, execute, and monitor them automatically, plus offline message queuing, session management upgrades, and dozens of reliability fixes.

- Orchestrator: define task dependency graphs (DAGs) with per-task model and working directory, auto-schedule execution across Claude, Codex, and Gemini, monitor progress with real-time status badges, and follow up on completed tasks via session resume.
- Pending message queue: messages sent while the CLI is busy are queued server-side and auto-dispatched when ready, with a queue panel UI, image count badges, and send-now option.
- Session management: Active/Inactive tab filter replaces the old toggle, device and agent filter dropdowns in history, session preview expand/collapse, metadata caching for faster listing, and CLI hot-upgrade support.
- File viewer: image preview with sharing support directly from the code browser.
- CLI: daemon auto-start on boot (`happy daemon enable`), restart command, Codex v0.116.0 with fast mode, message receipt tracking, and attribution setting (default off).
- DooTask: globalized WebSocket connection with real-time task updates, related task entry in session info, and persistent server-side connection.
- MCP tools: `preview_html` for full-page HTML preview, dual-mode long-press copy in tool details, and colon-separated tool naming support.
- Gemini and Codex compatibility: ACP result format normalization, tool ID prefix fallback matching, Codex v2 protocol fixes, and dynamic permission mode changes.
- 50+ bug fixes across session sharing, feed lifecycle, toast positioning, icon font preloading, markdown rendering, and git status reliability.

## Version 6 - 2026-03-04

The biggest Happy update ever — multi-agent, voice, workspaces, code browser, DooTask, session sharing, and self-hosting all land in one release, plus 200+ bug fixes across the board.

- Full multi-agent support: Claude Code, Codex, and Gemini are now equal first-class agents with session resume, duplicate/fork, per-agent model selection, and accurate cost tracking.
- LiveKit-based voice assistant with pluggable STT/LLM/TTS providers, microphone mute, thinking indicator, and context-aware conversations that understand your full app state.
- Multi-repo worktree workspaces: create workspaces spanning multiple repositories, manage branches per-repo, auto-generate CLAUDE.md, and create PRs with AI-powered code review.
- Built-in code browser with file navigation, Monaco editor, commit history, branch selector, and a full git changes page for staging, committing, and discarding changes.
- Session sharing: share sessions with friends via direct invite (NaCl Box E2E encryption) or public links (token-derived keys), with real-time sync, access control, and a public share web viewer.
- DooTask integration with task lists, detail pages, real-time WebSocket chat, emoji reactions, voice message playback, one-click AI session launch, and in-app task/project creation.
- OpenClaw gateway for connecting to external AI machines with secure Ed25519 key exchange, real-time streaming chat, and relay or direct connection modes.
- AI backend profiles with built-in presets for DeepSeek, Z.AI, OpenAI, Azure, and Google AI — switch LLM backends for Claude Code with custom environment variable mapping.
- Self-hosting with a single `docker-compose` command: Web app, API server, Voice gateway, Postgres, Redis, and MinIO all configured out of the box.
- Major sync reliability improvements: v3 messages API with seq-based sync, HTTP outbox for offline delivery, server-confirmed sends, and message loss prevention.
- Chat UX polish: image attachment and clipboard paste, message pagination, unread blue dot indicator, compact view, session search, /duplicate command, pull-to-refresh, and improved markdown tables.
- CLI: `happy update` self-upgrade command, `happy --version` displays all agent versions, worktree subdirectory detection.

## Version 5 - 2025-12-22

This release expands AI agent support and refines the voice experience, while improving markdown rendering for a better chat experience.

- We are working on adding Gemini support using ACP and hopefully fixing codex stability issues using the same approach soon! Stay tuned.
- Removed model configurations from agents. We were not able to keep up with the models so for now we are removing the configuration from the mobile app. You can still configure it through your CLIs, happy will simply use defaults.
- Elevenlabs ... is epxensive. Voice conversations will soon require a subscription after 3 free trials - we'll soon allow connecting your own ElevenLabs agent if you want to manage your own spendings.
- Improved markdown table rendering in chat - no more ASCII pipes `|--|`, actual formatted tables (layout still needs work, but much better!)

## Version 4 - 2025-09-12

This release revolutionizes remote development with Codex integration and Daemon Mode, enabling instant AI assistance from anywhere. Start coding sessions with a single tap while maintaining complete control over your development environment.

- Introduced Codex support for advanced AI-powered code completion and generation capabilities.
- Implemented Daemon Mode as the new default, enabling instant remote session initiation without manual CLI startup.
- Added one-click session launch from mobile devices, automatically connecting to your development machine.
- Added ability to connect anthropic and gpt accounts to account

## Version 3 - 2025-08-29

This update introduces seamless GitHub integration, bringing your developer identity directly into Happy while maintaining our commitment to privacy and security.

- Added GitHub account connection through secure OAuth authentication flow
- Integrated profile synchronization displaying your GitHub avatar, name, and bio
- Implemented encrypted token storage on our backend for additional security protection
- Enhanced settings interface with personalized profile display when connected
- Added one-tap GitHub disconnect functionality with confirmation protection
- Improved account management with clear connection status indicators

## Version 2 - 2025-06-26

This update focuses on seamless device connectivity, visual refinements, and intelligent voice interactions for an enhanced user experience.

- Added QR code authentication for instant and secure device linking across platforms
- Introduced comprehensive dark theme with automatic system preference detection
- Improved voice assistant performance with faster response times and reduced latency
- Added visual indicators for modified files directly in the session list
- Implemented preferred language selection for voice assistant supporting 15+ languages

## Version 1 - 2025-05-12

Welcome to Happy - your secure, encrypted mobile companion for Claude Code. This inaugural release establishes the foundation for private, powerful AI interactions on the go.

- Implemented end-to-end encrypted session management ensuring complete privacy
- Integrated intelligent voice assistant with natural conversation capabilities
- Added experimental file manager with syntax highlighting and tree navigation
- Built seamless real-time synchronization across all your devices
- Established native support for iOS, Android, and responsive web interfaces
