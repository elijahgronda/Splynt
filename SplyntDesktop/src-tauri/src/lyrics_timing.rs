use crate::models::{LyricsCueLine, LyricsLine, LyricsResult, LyricsWord, StructuredLyrics};

pub(crate) fn structured_lyrics(lyrics: StructuredLyrics) -> LyricsResult {
    let mut lines = lyrics.line;
    if lyrics.synced {
        for cue_line in lyrics.cue_line {
            if let Some(line) = lines.get_mut(cue_line.index) {
                if line.words.is_empty() && line.value == cue_line.value {
                    line.words = cue_words(&cue_line).unwrap_or_default();
                }
            }
        }
    }
    for line in &mut lines {
        line.start /= 1000.0;
        if lyrics.synced && line.words.is_empty() && line.value.contains('<') {
            *line = inline_timing(line.start, &line.value);
        }
    }
    lines.retain(|line| !line.value.trim().is_empty());
    if lyrics.synced {
        lines.sort_by(|left, right| left.start.total_cmp(&right.start));
    }
    LyricsResult {
        synced: lyrics.synced,
        lines,
    }
}

fn cue_words(line: &LyricsCueLine) -> Option<Vec<LyricsWord>> {
    let mut words = Vec::new();
    let mut cursor = 0;
    let mut previous_end = 0;
    for cue in &line.cue {
        let end_byte = cue.byte_end.checked_add(1)?;
        let end_time = cue.end.unwrap_or(cue.start);
        if cue.byte_start >= end_byte || cue.start < previous_end || end_time < cue.start {
            return None;
        }
        let gap = line.value.get(cursor..cue.byte_start)?;
        if !gap.is_empty() {
            words.push(LyricsWord {
                value: gap.into(),
                start: None,
                end: None,
            });
        }
        words.push(LyricsWord {
            value: line.value.get(cue.byte_start..end_byte)?.into(),
            start: Some(cue.start as f64 / 1000.0),
            end: cue.end.map(|end| end as f64 / 1000.0),
        });
        cursor = end_byte;
        previous_end = end_time;
    }
    if words.is_empty() {
        return None;
    }
    let tail = &line.value[cursor..];
    if !tail.is_empty() {
        words.push(LyricsWord {
            value: tail.into(),
            start: None,
            end: None,
        });
    }
    Some(words)
}

pub(crate) fn parse_lrc(source: &str) -> Vec<LyricsLine> {
    let mut lines: Vec<_> = source
        .lines()
        .filter_map(|raw| {
            let (stamp, value) = raw.trim_start().strip_prefix('[')?.split_once(']')?;
            let line = inline_timing(timestamp(stamp)?, value.trim());
            (!matches!(line.value.trim(), "" | "♪" | "♫" | "♪♪")).then_some(line)
        })
        .collect();
    lines.sort_by(|left, right| left.start.total_cmp(&right.start));
    lines
}

fn timestamp(stamp: &str) -> Option<f64> {
    let (minutes, seconds) = stamp.split_once(':')?;
    let minutes = minutes.parse::<u32>().ok()?;
    // LRC fractions are decimal seconds, with either centisecond or
    // millisecond precision. Leave other angle-bracket text alone.
    if !seconds
        .bytes()
        .all(|byte| byte.is_ascii_digit() || byte == b'.')
    {
        return None;
    }
    let seconds = seconds.parse::<f64>().ok()?;
    (seconds < 60.0).then_some(f64::from(minutes) * 60.0 + seconds)
}

fn inline_timing(start: f64, value: &str) -> LyricsLine {
    let mut open = None;
    let mut cursor = 0;
    let mut word_start = start;
    let mut ordered = true;
    let mut words = Vec::new();
    for (index, delimiter) in value.match_indices(['<', '>']) {
        if delimiter == "<" {
            open = Some(index);
            continue;
        }
        let Some(open) = open.take() else { continue };
        let Some(next) = timestamp(&value[open + 1..index]) else {
            continue;
        };
        let text = &value[cursor..open];
        if cursor != 0 || !text.is_empty() {
            ordered &= next >= word_start;
        }
        if !text.is_empty() {
            words.push(LyricsWord {
                value: text.into(),
                start: Some(word_start),
                end: Some(next),
            });
        }
        cursor = index + 1;
        word_start = next;
    }

    if cursor == 0 {
        return LyricsLine {
            start,
            value: value.into(),
            words,
        };
    }
    if cursor < value.len() {
        words.push(LyricsWord {
            value: value[cursor..].into(),
            start: Some(word_start),
            end: None,
        });
    }
    let value = words.iter().map(|word| word.value.as_str()).collect();
    if !ordered {
        words.clear();
    }
    LyricsLine {
        start,
        value,
        words,
    }
}

// Match iOS's estimate for a line-only sheet. Measure the faster nearby lines
// so a long instrumental gap doesn't spread the words across the silence.
pub(crate) fn estimate_words(result: &mut LyricsResult, duration: Option<f64>) {
    if !result.synced || result.lines.iter().all(|line| !line.words.is_empty()) {
        return;
    }
    let lines = &mut result.lines;
    let mut next_starts = vec![None; lines.len()];
    for index in (0..lines.len().saturating_sub(1)).rev() {
        let next = lines[index + 1].start;
        next_starts[index] = if next > lines[index].start {
            Some(next)
        } else {
            next_starts[index + 1]
        };
    }
    let syllables: Vec<_> = lines
        .iter()
        .map(|line| {
            line.value
                .split_whitespace()
                .map(syllable_count)
                .sum::<usize>()
        })
        .collect();
    let rates: Vec<_> = lines
        .iter()
        .zip(&next_starts)
        .zip(&syllables)
        .map(|((line, next), &count)| {
            let gap = (*next)? - line.start;
            ((0.5..=12.0).contains(&gap) && count >= 3).then_some(count as f64 / gap)
        })
        .collect();
    let global =
        upper_quartile(&mut rates.iter().flatten().copied().collect::<Vec<_>>()).unwrap_or(4.0);
    let line_count = lines.len();
    for (index, line) in lines.iter_mut().enumerate() {
        if !line.words.is_empty() || syllables[index] == 0 {
            continue;
        }
        let nearby = &rates[index.saturating_sub(5)..(index + 6).min(line_count)];
        let mut local = [0.0; 11];
        let mut count = 0;
        for rate in nearby.iter().flatten() {
            local[count] = *rate;
            count += 1;
        }
        let pace = upper_quartile(&mut local[..count])
            .unwrap_or(global)
            .clamp(2.0, 9.0);
        let mut end = line.start + syllables[index] as f64 / pace;
        for limit in [next_starts[index], duration].into_iter().flatten() {
            if limit.is_finite() && limit > line.start {
                end = end.min(limit);
            }
        }
        line.words = space_words(&line.value, line.start, end);
    }
}

fn upper_quartile(rates: &mut [f64]) -> Option<f64> {
    (rates.len() >= 4).then(|| {
        *rates
            .select_nth_unstable_by(rates.len() * 3 / 4, f64::total_cmp)
            .1
    })
}

fn space_words(text: &str, start: f64, end: f64) -> Vec<LyricsWord> {
    let mut pieces = text.split_inclusive(char::is_whitespace).peekable();
    let mut weighted = Vec::new();
    let mut total = 0.0;
    while let Some(piece) = pieces.next() {
        let word = piece.trim();
        let mut weight = if word.is_empty() {
            0.0
        } else {
            syllable_count(word) as f64
        };
        if word.ends_with([',', ';', ':']) && pieces.peek().is_some() {
            weight += 0.5;
        }
        total += weight;
        weighted.push((piece, weight));
    }
    let mut cursor = start;
    weighted
        .into_iter()
        .map(|(piece, weight)| {
            let word = if weight > 0.0 {
                let next = cursor + (end - start) * weight / total;
                let word = LyricsWord {
                    value: piece.into(),
                    start: Some(cursor),
                    end: Some(next),
                };
                cursor = next;
                word
            } else {
                LyricsWord {
                    value: piece.into(),
                    start: None,
                    end: None,
                }
            };
            word
        })
        .collect()
}

fn syllable_count(word: &str) -> usize {
    let letters: Vec<_> = word
        .chars()
        .filter(|character| character.is_alphabetic())
        .flat_map(char::to_lowercase)
        .collect();
    if letters.iter().any(|&character| {
        matches!(character as u32,
            0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF
        )
    }) {
        return letters.len();
    }
    let vowel = |character| "aeiouyàáâãäåæèéêëìíîïòóôõöøœùúûüýÿаеёиоуыэюя".contains(character);
    let mut groups = 0;
    let mut in_group = false;
    for &letter in &letters {
        let is_vowel = vowel(letter);
        groups += usize::from(is_vowel && !in_group);
        in_group = is_vowel;
    }
    let silent_e = match letters.as_slice() {
        [.., before, 'l', 'e'] => vowel(*before),
        [.., before, 'e'] => !vowel(*before),
        [.., stem, 'e', 'd'] => !vowel(*stem) && !"td".contains(*stem),
        [.., stem, 'e', 's'] => !vowel(*stem) && !"sxzcgh".contains(*stem),
        _ => false,
    };
    if groups == 0 {
        (letters.len() / 2).max(1)
    } else {
        (groups - usize::from(silent_e)).max(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_line_only_words_from_nearby_pace_and_preserves_exact_cues() {
        let mut result = LyricsResult {
            synced: true,
            lines: parse_lrc(concat!(
                "[00:01.00]I can sing\n[00:02.00]I can sing\n",
                "[00:03.00]I can sing\n[00:04.00]I can sing\n",
                "[00:05.00]I love melodies\n",
                "[00:30.00]<00:30.00>Hold <00:33.00>me<00:34.00>\n",
                "[00:35.00]The end"
            )),
        };
        estimate_words(&mut result, Some(35.25));
        let estimated = &result.lines[4].words;
        assert_eq!(
            estimated
                .iter()
                .map(|word| word.value.as_str())
                .collect::<String>(),
            "I love melodies"
        );
        assert!((estimated[1].start.unwrap() - (5.0 + 1.0 / 3.0)).abs() < 0.00001);
        assert!(estimated[2].end.unwrap() < 7.0);
        assert_eq!(result.lines[5].words[1].start, Some(33.0));
        assert_eq!(result.lines[5].words[1].end, Some(34.0));
        assert_eq!(result.lines[6].words[1].end, Some(35.25));
    }

    #[test]
    fn leaves_plain_and_empty_sheets_without_word_timings() {
        let mut result = LyricsResult {
            synced: false,
            lines: parse_lrc("[00:00.00]Plain lyrics"),
        };
        estimate_words(&mut result, Some(10.0));
        assert!(result.lines[0].words.is_empty());
        result.synced = true;
        result.lines.clear();
        estimate_words(&mut result, None);
        assert!(result.lines.is_empty());
    }
}
