"""Deterministic daily motivational quotes."""

QUOTES = [
    ("Start badly. Starting beats planning every single time.", "Daily Lock In"),
    ("Two minutes of action breaks hours of overthinking.", "Daily Lock In"),
    ("You don't need motivation to open the first page.", "Daily Lock In"),
    ("Small steps done today beat huge plans left for Monday.", "Daily Lock In"),
    ("Done is louder than perfect.", "Daily Lock In"),
    ("Your future self is watching what you do in the next 10 minutes.", "Daily Lock In"),
    ("Shrink the task until starting feels easy.", "Daily Lock In"),
    ("Consistency builds streaks. Streaks build identity.", "Daily Lock In"),
    ("Don't break the chain — even one tiny win counts today.", "Daily Lock In"),
    ("Momentum arrives after you begin, not before.", "Daily Lock In"),
    ("Pick one thing. Finish it before scrolling.", "Daily Lock In"),
    ("Action cures anxiety. Take the first tiny step now.", "Daily Lock In"),
]


def daily_quote(day) -> str:
    return QUOTES[day.toordinal() % len(QUOTES)][0]
