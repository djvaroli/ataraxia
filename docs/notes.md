# Ataraxia notes

Highlights, notes, and questions to Claude on a lesson: what is stored, how a note
stays with its passage, and how questions are answered. Product rules are in
[product](product.md#notes); tables and endpoints in [architecture](architecture.md).

The owner wants two things: to mark something they would otherwise forget and find it
again later, and to have something unclear cleared up without leaving the lesson.

## A note

A note belongs to one lesson and is attached to a passage (a highlight) or to the
lesson as a whole. It holds a short conversation in order: the owner's own messages,
their questions to Claude, and Claude's answers.

| The owner | What happens |
| --- | --- |
| Highlights a passage | A note with the passage and no messages |
| Writes a note, on a passage or on the lesson | A message is added |
| Asks Claude: types `@ai`, uses the Ask switch, or taps Explain | The message is marked as a question and queued; the answer arrives in the same note |
| Replies | Once Claude has answered in a note, a reply goes to Claude unless the owner switches to a plain note |
| Turns an answer into a lesson | "Go deeper" opens with the passage and question filled in, to edit and send; an ordinary [follow-up](lessons.md#requests-and-jobs) |

- Plain messages can be edited and deleted. A question can be deleted only when it
  failed; otherwise it and its answer go when the note goes, so an answer never sits
  under words it did not answer.
- Deleting a note deletes its text. The activity record keeps only its ID.
- A note has at most one unanswered question. Plain messages can be added meanwhile.
- The first answer also gives the note a short title, so a question can be recognized
  in a list months later.
- The client chooses the IDs of new notes and messages. Repeating a request with the
  same ID returns the stored note, so a retry on a bad connection never adds a copy.

## Keeping a note with its passage

Lessons do not change today, but the owner expects to edit them later, by hand or by
asking Claude. A note therefore stores the words it was made on, not only a position,
and finds its place again each time the lesson is shown.

The reader defines a lesson's **reading text**: the text of each paragraph, heading,
list item, table cell, code block, and displayed formula in the body, then the key
ideas, then the glossary, in order and separated by line breaks. It is the text as
displayed, with typographic quotes; a formula counts as its TeX source (`\(x^2\)`) and
is always marked whole. New parts go at the end, so positions stay valid.

| Stored | Used for |
| --- | --- |
| `quote` | The marked words, up to 4,000 characters |
| `prefix`, `suffix` | Up to 40 characters on each side, to tell repeated phrases apart |
| `start` | Position in the reading text (UTF-16 units, as JavaScript counts) |
| `paragraph`, `paragraph_index` | The paragraph where the quote starts, and its number |

Finding the passage again:

1. The quote is still at `start` with the same surroundings: done. This is every note
   on a lesson that has not changed.
2. Otherwise pick the paragraph most like the stored one, and look for the quote
   everywhere. Prefer an occurrence in that paragraph, then the one with the most
   matching surroundings, then the nearest. Outside that paragraph a short quote
   counts only when its surroundings match too, so "the" never jumps to a random "the".
3. The words are gone: the note stays beside that paragraph (or, failing that, the
   same paragraph number) and shows the original passage.

The server stores these fields and gives the passage to Claude; only the reader
interprets positions.

## Questions

Asking inserts a row in `note_questions` with the message. The worker answers
questions on their own thread, one at a time, checking every second, so a question
never waits behind a lesson that takes minutes to write.

Attempts, error codes, usage-limit waiting, and recovery after a restart follow the
same rules as [lesson jobs](lessons.md#attempts-and-errors). Limits are separate:

- `ATARAXIA_MAX_QUESTIONS_PER_DAY` (default 50) counts today's calls in
  `answer_calls` plus the questions still queued; calls refused for login or usage
  limits do not count. Calls are kept when a note is deleted, so deleting does not
  reset the limit.
- At most ten questions wait at once.

An answer, or a final failure, marks the note unread. Opening the note clears the
mark, but only up to what the reader had loaded, so an answer that arrives at that
moment is not missed.

### What Claude receives

The lesson's title, subject, body, and key ideas; the passage and its paragraph; the
earlier messages in the same note (the latest 20,000 characters); and the question.
Nothing from other notes, other lessons, or the activity record is sent. A plain
message is sent only when a later question is asked in the same note.

Answers use `claude-opus-5-5` with high effort, the owner's choice, through the same
restricted CLI call as lessons ([how](lessons.md#calling-claude)) with
`--effort high` and a three-minute limit. Structured output returns `answer_markdown`
(up to 12,000 characters) and `title` (up to 80). The prompt asks for the answer first,
in as few words as clear it up, at the lesson's level; for plain statements of doubt;
and for a correction when the lesson itself is wrong. It lives in
`backend/src/ataraxia/adapters/prompts/answer_system.md`.

Answers are model output and are displayed with the same inert Markdown as lessons:
no HTML, images, or links.

## In the reader

- Selecting text in the reading text shows **Highlight · Note · Ask · Explain**: above
  the selection with a mouse, along the bottom edge on a touch screen, clear of the
  phone's own copy menu. The passage stays marked while the note is being written.
- Tapping a marked passage opens its note. Where notes overlap, the shortest passage
  opens. Selecting exactly an existing passage reuses its note.
- The note opens beside the text on a wide screen and as a sheet over the lower part of
  a phone's screen. The lesson can still be scrolled and marked while it is open.
- A notes button in the top bar shows the count, lists the lesson's notes, and adds one
  about the whole lesson.
- While an answer is on its way the reader checks every few seconds and stops when it
  arrives. Leaving is fine: the answer is stored either way.
- `/lessons/{id}?note={note_id}` opens the lesson at a note's passage.
- Text the owner has typed is kept until the server confirms it is saved.

## Finding notes again

**Notes**, in the bottom navigation, lists every note, latest activity first, under the
lesson each belongs to. Filters: highlights (no messages), notes (the owner wrote
something), questions, unread answers, and subject; search covers passages, messages,
titles, and lesson titles. A dot on the Notes tab means an answer is waiting to be read.

**Today** shows one note from an earlier day. The choice is fixed for the day and is not
stored: each earlier note gets a hash of its ID and the date, and the smallest wins.

## Choices

| Question | Choice | Not chosen |
| --- | --- | --- |
| Shape | One conversation per note | Separate highlight, comment, and chat records: three lists to keep in step, and an answer far from its passage |
| Position | Quote, surroundings, and paragraph | Offsets alone: every later edit would move or break notes. IDs written into the Markdown: marks in the lesson text itself, and lost when Claude rewrites it |
| Drawing highlights | Marks added to the parsed Markdown tree before React renders it | Wrapping DOM nodes after rendering, which React overwrites; the CSS Custom Highlight API, which has no elements to tap |
| Answer delivery | Polling | Streaming: a test of two real questions returned complete answers in about 8 seconds |
| Queue | Own table, thread, and limits in the same worker | The lesson queue: questions would wait behind lessons. A second container: another process with the Claude login |
