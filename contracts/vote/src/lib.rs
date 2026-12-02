//! A vote for a club, a class or an event.
//!
//! The owner opens a question with two to six choices and an end time. Each
//! wallet votes once on each question, by signing its own `vote` call, before
//! the end time and only for a choice on that question's list. Anyone can read
//! each question and its counts at any time, during the vote and after it.
//!
//! Nothing can change a vote or a count except a new vote: there is no call to
//! edit, close early, delete or reset a question, no upgrade, and the owner
//! cannot vote for anyone else. The owner (OpenZeppelin `Ownable`) is fixed when
//! the contract is published; no call hands it over.
//!
//! Votes are public: each one is a signed call that anyone can see on Stellar
//! Expert, with the wallet and the choice.
//!
//! Built for Stellar's test network only; it has had no independent audit.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, String, Vec,
};
use stellar_access::ownable;
use stellar_macros::only_owner;

#[cfg(test)]
mod test;

/// Stellar closes a ledger about every five seconds. This is the convention
/// OpenZeppelin's own `DAY_IN_LEDGERS = 17280` uses.
const SECONDS_PER_LEDGER: u64 = 5;

/// The longest a question may stay open: 90 days from the moment it opens.
pub const LONGEST_VOTE_SECONDS: u64 = 90 * 24 * 60 * 60;

/// How long a question, its counts and its votes stay alive after its end, so
/// the result can still be read without a restore. With the longest vote that
/// is 150 days, inside the network's cap on a record's life (about 180 days).
pub const RESULT_KEPT_SECONDS: u64 = 60 * 24 * 60 * 60;

/// The fewest and the most choices one question may have.
pub const FEWEST_CHOICES: u32 = 2;
pub const MOST_CHOICES: u32 = 6;

/// The longest question and the longest choice, in bytes of UTF-8 text.
pub const QUESTION_MOST_BYTES: u32 = 200;
pub const CHOICE_MOST_BYTES: u32 = 80;

/// Every refusal this contract makes, numbered from 900 so that none reads as
/// the test money's (1 to 15) or OpenZeppelin's (100 to 410, and 1000 up). A
/// call the owner did not sign is refused by the network's signature check,
/// which carries no number of this contract's.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The constructor's owner was the contract itself, which can never sign.
    OwnerIsContract = 900,
    /// The question's words were empty.
    QuestionEmpty = 901,
    /// The question's words were longer than `QUESTION_MOST_BYTES`.
    QuestionTooLong = 902,
    /// Fewer than `FEWEST_CHOICES` choices were given.
    TooFewChoices = 903,
    /// A choice was given after an empty one: the choices must come first, in order.
    ChoiceAfterEmpty = 904,
    /// A choice's words were longer than `CHOICE_MOST_BYTES`.
    ChoiceTooLong = 905,
    /// The same choice was given twice.
    ChoiceRepeated = 906,
    /// The end time was not after the current ledger time.
    EndNotAfterNow = 907,
    /// The end time was more than `LONGEST_VOTE_SECONDS` away.
    EndTooFar = 908,
    /// No question has this number.
    NoSuchQuestion = 909,
    /// A vote at or after the question's end time.
    VotingEnded = 910,
    /// A vote for a choice number that is not on the question's list.
    NoSuchChoice = 911,
    /// A second vote by the same wallet on the same question.
    AlreadyVoted = 912,
    /// A vote naming the contract itself as the voter.
    VoterIsContract = 913,
    /// No more question numbers are left (more than four billion questions).
    TooManyQuestions = 914,
    /// A count would pass the largest number the contract can hold.
    CountOverflow = 915,
    /// A question or a choice was not plain text: bytes that are not UTF-8, a
    /// control character or a line break, one of the listed invisible characters,
    /// a joiner at the start or the end, or a space of any kind at the start or the end.
    TextNotPlain = 916,
}

/// One question as it was opened. Never changes afterwards.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Question {
    /// The question's words.
    pub text: String,
    /// The choices, in order: choice number 1 is the first.
    pub choices: Vec<String>,
    /// The ledger time the question opened, in seconds.
    pub opened_at: u64,
    /// The ledger time voting ends, in seconds. A vote at this time or later is refused.
    pub ends_at: u64,
}

/// What `question` answers: the question, its counts so far, and whether
/// voting is still open at the current ledger time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuestionView {
    pub text: String,
    pub choices: Vec<String>,
    pub opened_at: u64,
    pub ends_at: u64,
    /// One count for each choice, in the same order as `choices`.
    pub votes: Vec<u32>,
    /// True while the current ledger time is before `ends_at`.
    pub open: bool,
}

// OpenZeppelin's `Ownable` keeps its own records in this same instance storage,
// under keys named `Owner` and `PendingOwner`. A `#[contracttype]` enum key is
// stored by its variant name, so no variant here may use one of OpenZeppelin's
// names (the kit's list in `docs/stellar/contracts.md`).
#[contracttype]
#[derive(Clone)]
enum DataKey {
    /// Instance storage: how many questions have been opened. Question numbers run from 1.
    QuestionsOpened,
    /// Persistent storage: question number n, as it was opened.
    Question(u32),
    /// Persistent storage: question number n's counts, one for each choice.
    Tally(u32),
    /// Persistent storage: the choice number one wallet voted for on question n.
    Ballot(u32, Address),
}

/// The owner opened a question.
#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuestionOpened {
    #[topic]
    pub question_id: u32,
    pub ends_at: u64,
}

/// A wallet voted.
#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Voted {
    #[topic]
    pub question_id: u32,
    #[topic]
    pub voter: Address,
    pub choice: u32,
}

#[contract]
pub struct Vote;

#[contractimpl]
impl Vote {
    /// Runs once, when the contract is published: sets the owner, the only wallet that opens questions.
    pub fn __constructor(e: &Env, owner: Address) {
        // The contract has no way to sign, so as its own owner it could never open a question.
        if owner == e.current_contract_address() {
            panic_with_error!(e, Error::OwnerIsContract);
        }
        ownable::set_owner(e, &owner);
        let ledgers = keep_alive_ledgers(e, e.ledger().timestamp());
        e.storage().instance().extend_ttl(ledgers, ledgers);
    }

    /// Owner only: opens a new question with two to six choices that voting ends at `ends_at`; leave unused choices empty, at the end.
    #[only_owner]
    #[allow(clippy::too_many_arguments)]
    pub fn open_question(
        e: &Env,
        question: String,
        ends_at: u64,
        choice_1: String,
        choice_2: String,
        choice_3: String,
        choice_4: String,
        choice_5: String,
        choice_6: String,
    ) -> Result<u32, Error> {
        if question.is_empty() {
            return Err(Error::QuestionEmpty);
        }
        if question.len() > QUESTION_MOST_BYTES {
            return Err(Error::QuestionTooLong);
        }
        if !is_plain(&question) {
            return Err(Error::TextNotPlain);
        }
        let given = [choice_1, choice_2, choice_3, choice_4, choice_5, choice_6];
        let mut choices: Vec<String> = Vec::new(e);
        let mut seen_empty = false;
        for choice in given {
            if choice.is_empty() {
                seen_empty = true;
                continue;
            }
            if seen_empty {
                return Err(Error::ChoiceAfterEmpty);
            }
            if choice.len() > CHOICE_MOST_BYTES {
                return Err(Error::ChoiceTooLong);
            }
            if !is_plain(&choice) {
                return Err(Error::TextNotPlain);
            }
            if choices.contains(&choice) {
                return Err(Error::ChoiceRepeated);
            }
            choices.push_back(choice);
        }
        if choices.len() < FEWEST_CHOICES {
            return Err(Error::TooFewChoices);
        }
        let now = e.ledger().timestamp();
        if ends_at <= now {
            return Err(Error::EndNotAfterNow);
        }
        if ends_at - now > LONGEST_VOTE_SECONDS {
            return Err(Error::EndTooFar);
        }
        let question_id = questions_opened(e)
            .checked_add(1)
            .ok_or(Error::TooManyQuestions)?;

        let mut votes: Vec<u32> = Vec::new(e);
        for _ in 0..choices.len() {
            votes.push_back(0);
        }
        let opened = Question {
            text: question,
            choices,
            opened_at: now,
            ends_at,
        };
        let question_key = DataKey::Question(question_id);
        let tally_key = DataKey::Tally(question_id);
        let ledgers = keep_alive_ledgers(e, ends_at);
        let persistent = e.storage().persistent();
        persistent.set(&question_key, &opened);
        persistent.set(&tally_key, &votes);
        persistent.extend_ttl(&question_key, ledgers, ledgers);
        persistent.extend_ttl(&tally_key, ledgers, ledgers);
        e.storage()
            .instance()
            .set(&DataKey::QuestionsOpened, &question_id);
        e.storage().instance().extend_ttl(ledgers, ledgers);

        QuestionOpened {
            question_id,
            ends_at,
        }
        .publish(e);
        Ok(question_id)
    }

    /// Any wallet, signing this call itself: votes for choice number `choice` (1 is the first) on question `question_id`, once, before its end.
    pub fn vote(e: &Env, voter: Address, question_id: u32, choice: u32) -> Result<(), Error> {
        // Before any signature check, as the fundraiser does for its own address.
        if voter == e.current_contract_address() {
            return Err(Error::VoterIsContract);
        }
        voter.require_auth();
        let question = read_question(e, question_id)?;
        if e.ledger().timestamp() >= question.ends_at {
            return Err(Error::VotingEnded);
        }
        if choice == 0 || choice > question.choices.len() {
            return Err(Error::NoSuchChoice);
        }
        let ballot_key = DataKey::Ballot(question_id, voter.clone());
        let persistent = e.storage().persistent();
        if persistent.has(&ballot_key) {
            return Err(Error::AlreadyVoted);
        }
        let tally_key = DataKey::Tally(question_id);
        let mut votes = read_votes(e, question_id);
        let index = choice - 1;
        let count = votes
            .get(index)
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(Error::CountOverflow)?;
        votes.set(index, count);

        let ledgers = keep_alive_ledgers(e, question.ends_at);
        persistent.set(&ballot_key, &choice);
        persistent.set(&tally_key, &votes);
        persistent.extend_ttl(&ballot_key, ledgers, ledgers);
        persistent.extend_ttl(&tally_key, ledgers, ledgers);
        persistent.extend_ttl(&DataKey::Question(question_id), ledgers, ledgers);
        e.storage().instance().extend_ttl(ledgers, ledgers);

        Voted {
            question_id,
            voter,
            choice,
        }
        .publish(e);
        Ok(())
    }

    /// Anyone: the wallet that opens questions.
    pub fn owner(e: &Env) -> Address {
        // Always present: the constructor sets it before the contract exists.
        ownable::get_owner(e).unwrap()
    }

    /// Anyone: how many questions have been opened; the newest has this number.
    pub fn question_count(e: &Env) -> u32 {
        questions_opened(e)
    }

    /// Anyone: question number `question_id`, its counts so far and whether voting is open.
    pub fn question(e: &Env, question_id: u32) -> Result<QuestionView, Error> {
        let question = read_question(e, question_id)?;
        let open = e.ledger().timestamp() < question.ends_at;
        Ok(QuestionView {
            text: question.text,
            choices: question.choices,
            opened_at: question.opened_at,
            ends_at: question.ends_at,
            votes: read_votes(e, question_id),
            open,
        })
    }

    /// Anyone: the choice number `voter` voted for on question `question_id`, or nothing if it has not voted.
    pub fn ballot(e: &Env, question_id: u32, voter: Address) -> Option<u32> {
        e.storage()
            .persistent()
            .get(&DataKey::Ballot(question_id, voter))
    }
}

fn questions_opened(e: &Env) -> u32 {
    e.storage()
        .instance()
        .get(&DataKey::QuestionsOpened)
        .unwrap_or(0)
}

fn read_question(e: &Env, question_id: u32) -> Result<Question, Error> {
    e.storage()
        .persistent()
        .get(&DataKey::Question(question_id))
        .ok_or(Error::NoSuchQuestion)
}

fn read_votes(e: &Env, question_id: u32) -> Vec<u32> {
    // Written beside the question when it opens, so present whenever the question is.
    e.storage()
        .persistent()
        .get(&DataKey::Tally(question_id))
        .unwrap()
}

/// True when `text` is UTF-8 with no control character (C0, DEL and C1, so
/// every line feed and U+0085), no line or paragraph separator, none of the
/// listed invisible characters, and no space of any kind and no joiner at
/// either end. The two joiners may stand inside a text, where emoji such as a
/// coder or a rainbow flag and words in Persian or Sinhala need them. Letters
/// that only look alike still pass. A text longer than the buffer is never
/// plain (both callers check the length first anyway).
fn is_plain(text: &String) -> bool {
    let length = text.len() as usize;
    let mut buffer = [0u8; QUESTION_MOST_BYTES as usize];
    if length > buffer.len() {
        return false;
    }
    let bytes = &mut buffer[..length];
    text.copy_into_slice(bytes);
    let Ok(words) = core::str::from_utf8(bytes) else {
        return false;
    };
    if words.starts_with(char::is_whitespace) || words.ends_with(char::is_whitespace) {
        return false;
    }
    if words.starts_with(is_joiner) || words.ends_with(is_joiner) {
        return false;
    }
    !words.chars().any(|letter| letter.is_control() || is_invisible(letter))
}

/// The zero-width non-joiner and joiner: allowed inside a text, never at an end.
fn is_joiner(letter: char) -> bool {
    letter == '\u{200C}' || letter == '\u{200D}'
}

/// Line and paragraph separators, and the invisible characters a text can
/// hide: the soft hyphen, the Arabic letter mark, the Hangul fillers, the
/// Mongolian vowel separator, the zero-width space, direction marks, embeddings,
/// overrides and isolates, word joiners and invisible operators, the deprecated
/// format characters, the braille blank, the byte-order mark and the
/// interlinear annotation marks.
fn is_invisible(letter: char) -> bool {
    matches!(
        letter,
        '\u{00AD}'
            | '\u{061C}'
            | '\u{115F}'
            | '\u{1160}'
            | '\u{180E}'
            | '\u{200B}'
            | '\u{200E}'
            | '\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{2800}'
            | '\u{3164}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF9}'..='\u{FFFB}'
    )
}

/// How many ledgers to keep a record alive for: through `ends_at` plus the
/// result window, and never less than the result window from now, capped at
/// the network's maximum.
fn keep_alive_ledgers(e: &Env, ends_at: u64) -> u32 {
    let now = e.ledger().timestamp();
    let keep_until = ends_at.max(now).saturating_add(RESULT_KEPT_SECONDS);
    let ledgers = keep_until.saturating_sub(now).div_ceil(SECONDS_PER_LEDGER);
    let max = e.storage().max_ttl();
    u32::try_from(ledgers).map_or(max, |ledgers| ledgers.min(max))
}
