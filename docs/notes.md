# Ataraxia notes

Highlights, notes, and questions to Claude on a lesson: what is stored, how a note
stays with its passage, and how questions are answered. Product rules are in
[product](product.md#notes); tables and endpoints in [architecture](architecture.md).

The owner wants two things: to mark something they would otherwise forget and find it
again later, and to have something unclear cleared up without leaving the lesson.

## A note

A note belongs to one lesson and is attached to a passage (a highlight) or to the
lesson as a whole. It holds the owner's messages in order. A message can be a question
to Claude, and then its answer is stored with it and always shown directly below it.

| The owner | What happens |
| --- | --- |
| Highlights a passage | A note with the passage and no messages |
| Writes a note, on a passage or on the lesson | A message is added |
| Asks Claude: types `@ai`, uses the Ask switch, or taps Explain | The message is added as a question and queued. Explain sends "Explain this" |
| Replies | Once Claude has answered in a note, a reply goes to Claude unless the owner switches to a plain note |
| Goes deeper from an answer | "Go deeper" opens with the question and as much of the passage as fits, to edit and send. It is an ordinary [follow-up](lessons.md#requests-and-jobs) with its own record, which outlives the note |

- Plain messages can be edited. Any message can be deleted at any time; a question
  takes its answer with it, and an answer still on its way is dropped.
- A note about the lesson as a whole goes with its last message; a highlight stays.
- Deleting a note removes its text for good, so the reader asks first when anything is
  written in it. The activity record keeps only the note's ID.
- A note has at most one unanswered question. Plain messages can be added meanwhile.
- Each answer comes with a short title. The first one names the note, so a question can be
  recognized in a list months later.
- The client chooses the IDs of notes and messages and sends them with `PUT`. A repeated
  request changes nothing, and a plain message sent again with other words is an edit,
  so trying again on a bad connection adds no copy. The reader keeps the ID only while
  the text still begins with what was sent: that may have arrived, and other words would
  replace it. A question's words cannot change once it is stored (409).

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
| `quote` | The marked words, up to 4,000 characters; the reader refuses a longer selection |
| `prefix`, `suffix` | Up to 40 characters on each side, to tell repeated phrases apart |
| `start` | Position in the reading text (UTF-16 units, as JavaScript counts) |
| `paragraph`, `paragraph_index` | The paragraph where the quote starts (its first 4,000 characters), and its number |

Finding the passage again:

1. The quote is still at `start` with the same surroundings: done. This is every note
   on a lesson that has not changed.
2. Otherwise look for the quote everywhere, also across a paragraph break. Each
   character around it that is as stored speaks for an occurrence; so does being in the
   paragraph most like the stored one, as much as twelve characters, if the stored one
   had the quote once. The occurrence with the most of this wins, then the nearest. So a
   note goes with its sentence when a paragraph is split or the sentence moves. A quote
   under 20 characters needs at least those twelve, and is never found inside another
   word, a number, or a formula: "the" does not jump to a random "the", nor "art" into
   "heart". A table often has the same in several short cells, so of those only the one
   with the stored paragraph number counts as the stored one.
3. The words are gone: the note stays beside the paragraph most like the stored one (or,
   failing that, the same paragraph number) and shows the original passage.

The server stores these fields and gives the passage to Claude; only the reader
interprets positions.

## Questions

Asking stores the message with a row in `note_questions`. The worker answers questions
on their own thread, one at a time, checking every second, so a question never waits
behind a lesson that takes minutes to write.

Attempts, error codes, usage-limit waiting, and recovery after a restart follow the
same rules as [lesson jobs](lessons.md#attempts-and-errors); each thread recovers only
its own work. The daily limit is separate: `ATARAXIA_MAX_QUESTIONS_PER_DAY` (default
50) counts today's calls in `answer_calls` plus the questions still queued. Calls
refused for login or usage limits do not count, and calls are kept when a note is
deleted, so deleting does not reset the limit. A question over the limit is stored as
failed, with that reason, so its words are kept and it can be tried again the next day.

An answer, or a question that fails for good, is unread until its note is opened. Opening
clears the mark only up to what the reader had loaded, so an answer that arrives at that
moment is not missed. The title and the unread mark are stored with the question they
belong to, so neither can outlive it.

### What Claude receives

The lesson's title, subject, body, key ideas, and glossary; the passage and its
paragraph; what was written earlier in the same note, answers included (the latest
messages, up to 24,000 characters); and the question. Nothing from other notes, other
lessons, or the activity record is sent. A plain message is sent only when a later
question is asked in the same note.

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
  phone's own copy menu. The first letter of each also works as a key while text is
  selected. The passage stays marked while the note is being written.
- Tapping a marked passage opens its note. Where notes overlap, the shortest passage
  opens. Selecting exactly an existing passage reuses its note.
- The note opens beside the text on a wide screen and as a sheet over the lower part of
  a phone's screen. The lesson can still be scrolled and marked while it is open.
- A notes button in the top bar shows the count, lists the lesson's notes, and adds one
  about the whole lesson.
- While an answer is on its way the reader checks every few seconds and stops when it
  arrives. The answer is stored either way, so leaving is fine. An owner who has closed
  the note and reads on sees a dot on the passage and on the notes button.
- A question that has to wait says why, as lessons do: a usage limit with the time of
  the next try, or no answer from the worker.
- `/lessons/{id}?note={note_id}` opens the lesson at a note's passage.
- Text typed but not yet stored is kept in the browser for each note, also after
  leaving the page, until the server confirms it or the owner discards it or signs out;
  the settings say so beside the button. So is a highlight that could not be stored; the
  reader says so and offers to try again. Text typed after deleting a note, while that
  is still on its way, is kept as a new one.
- Text begun as a plain note stays one when an answer arrives before it is saved, also
  after closing the note or the page, or clearing the box to write something else. A box
  cleared of a question goes on asking, unless that question turns out to be stored.

## Finding notes again

**Notes**, in the bottom navigation, lists every note, latest activity first, under the
lesson each belongs to. Filters: passages only marked, notes the owner wrote,
questions, unread, and subject. One note can be both written in and asked in. Search
covers passages, messages, answers, titles, and lesson titles. The page's address keeps
the filters and the search, so Back from a lesson returns to the same list.

A dot on the Notes tab means something arrived that has not been read: an answer, or a
question that failed. The app looks for it when a screen opens, and every few seconds
while a question is waiting; the list follows.

**Today** shows one note from an earlier day. The choice is fixed for the day and is not
stored: each earlier note gets a hash of its ID and the date, and the smallest wins.

## Choices

| Question | Choice | Not chosen |
| --- | --- | --- |
| Shape | One conversation per note, with each answer stored in its question | Separate highlight, comment, and chat records: three lists to keep in step. Answers as messages of their own: one can land under words it does not answer |
| Position | Quote, surroundings, and paragraph | Offsets alone: every later edit would move or break notes. IDs written into the Markdown: marks in the lesson text itself, and lost when Claude rewrites it |
| Drawing highlights | Marks added to the parsed Markdown tree before React renders it | Wrapping DOM nodes after rendering, which React overwrites; the CSS Custom Highlight API, which has no elements to tap |
| Answer delivery | Polling | Streaming: a test of two real questions returned complete answers in about 8 seconds |
| Queue | Own table, thread, and limit in the same worker | The lesson queue: questions would wait behind lessons. A second container: another process with the Claude login |
| Over the daily limit | Store the question as failed | Refuse it (as lessons do): the owner's words would be lost with it |
