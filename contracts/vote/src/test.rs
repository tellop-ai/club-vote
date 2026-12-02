//! The vote's promises, one test each (t01-t24), with each limit tested on it
//! and one on each side. Every test runs with no network and writes no file.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::EnvTestConfig,
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    vec, ConversionError, Env, IntoVal, InvokeError, Symbol,
};

/// A ledger time in 2026, so "now" is realistic.
const START: u64 = 1_790_000_000;
const DAY: u64 = 24 * 60 * 60;
const FRIDAY: u64 = START + 4 * DAY;

/// A test environment that writes no snapshot files into the crate.
fn new_env() -> Env {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger().set_timestamp(START);
    env
}

/// One published vote, with every signature mocked unless a test says otherwise.
struct Fixture {
    env: Env,
    owner: Address,
    vote: VoteClient<'static>,
}

impl Fixture {
    fn new() -> Self {
        let env = new_env();
        let owner = Address::generate(&env);
        // Registered first: a constructor that asked for a signature fails here, as at publish.
        let id = env.register(Vote, VoteArgs::__constructor(&owner));
        env.mock_all_auths();
        let vote = VoteClient::new(&env, &id);
        Fixture { env, owner, vote }
    }

    fn text(&self, words: &str) -> String {
        String::from_str(&self.env, words)
    }

    /// Six choice arguments: the given ones first, the rest empty.
    fn six(&self, given: &[&str]) -> [String; 6] {
        core::array::from_fn(|i| self.text(given.get(i).copied().unwrap_or("")))
    }

    fn try_open(
        &self,
        question: &str,
        ends_at: u64,
        given: &[&str],
    ) -> Result<Result<u32, ConversionError>, Result<Error, InvokeError>> {
        let [c1, c2, c3, c4, c5, c6] = self.six(given);
        self.vote
            .try_open_question(&self.text(question), &ends_at, &c1, &c2, &c3, &c4, &c5, &c6)
    }

    /// The club's question: three choices, voting ends on Friday.
    fn open_club_question(&self) -> u32 {
        self.try_open(
            "What should the club's next project be?",
            FRIDAY,
            &["A robot arm", "A drone", "A smart greenhouse"],
        )
        .unwrap()
        .unwrap()
    }

    fn votes(&self, question_id: u32) -> std::vec::Vec<u32> {
        self.vote.question(&question_id).votes.iter().collect()
    }

    /// The events this contract emitted in the last call.
    fn own_events(&self) -> soroban_sdk::testutils::ContractEvents {
        self.env
            .events()
            .all()
            .filter_by_contract(&self.vote.address)
    }

    fn persistent_ttl(&self, key: &DataKey) -> u32 {
        self.env
            .as_contract(&self.vote.address, || self.env.storage().persistent().get_ttl(key))
    }

    fn instance_ttl(&self) -> u32 {
        self.env
            .as_contract(&self.vote.address, || self.env.storage().instance().get_ttl())
    }
}

/// A text of exactly `bytes` bytes.
fn long_text(bytes: u32) -> std::string::String {
    "a".repeat(bytes as usize)
}

#[test]
fn t01_the_owner_is_set_at_publish_and_no_question_exists_yet() {
    let f = Fixture::new();
    assert_eq!(f.vote.owner(), f.owner);
    assert_eq!(f.vote.question_count(), 0);
    assert_eq!(f.vote.try_question(&1), Err(Ok(Error::NoSuchQuestion)));
    assert_eq!(f.vote.try_question(&0), Err(Ok(Error::NoSuchQuestion)));
}

#[test]
#[should_panic(expected = "Error(Contract, #900)")]
fn t02_the_contract_cannot_be_its_own_owner() {
    let env = new_env();
    let id = Address::generate(&env);
    env.register_at(&id, Vote, VoteArgs::__constructor(&id));
}

#[test]
fn t03_the_owner_opens_a_question_and_anyone_reads_it() {
    let f = Fixture::new();
    let question_id = f.open_club_question();
    assert_eq!(question_id, 1);
    assert_eq!(f.vote.question_count(), 1);
    let read = f.vote.question(&1);
    assert_eq!(read.text, f.text("What should the club's next project be?"));
    assert_eq!(
        read.choices,
        vec![
            &f.env,
            f.text("A robot arm"),
            f.text("A drone"),
            f.text("A smart greenhouse")
        ]
    );
    assert_eq!(read.opened_at, START);
    assert_eq!(read.ends_at, FRIDAY);
    assert_eq!(f.votes(1), [0, 0, 0]);
    assert!(read.open);
}

#[test]
fn t04_opening_emits_one_event_with_the_number_and_the_end() {
    let f = Fixture::new();
    f.open_club_question();
    assert_eq!(
        f.own_events(),
        vec![
            &f.env,
            (
                f.vote.address.clone(),
                vec![
                    &f.env,
                    Symbol::new(&f.env, "question_opened").into_val(&f.env),
                    1u32.into_val(&f.env),
                ],
                FRIDAY.into_val(&f.env),
            )
        ]
    );
}

#[test]
fn t05_only_the_owner_opens_a_question() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.env);
    let [c1, c2, c3, c4, c5, c6] = f.six(&["Yes", "No"]);
    let question = f.text("Pizza on Friday?");
    let open = MockAuthInvoke {
        contract: &f.vote.address,
        fn_name: "open_question",
        args: (&question, FRIDAY, &c1, &c2, &c3, &c4, &c5, &c6).into_val(&f.env),
        sub_invokes: &[],
    };
    // Signed by someone else: refused, and nothing opened.
    let by_stranger = [MockAuth {
        address: &stranger,
        invoke: &open,
    }];
    assert_eq!(
        f.vote
            .mock_auths(&by_stranger)
            .try_open_question(&question, &FRIDAY, &c1, &c2, &c3, &c4, &c5, &c6),
        Err(Err(InvokeError::Abort))
    );
    // Signed by nobody: refused the same way.
    assert_eq!(
        f.vote
            .mock_auths(&[])
            .try_open_question(&question, &FRIDAY, &c1, &c2, &c3, &c4, &c5, &c6),
        Err(Err(InvokeError::Abort))
    );
    assert_eq!(f.vote.question_count(), 0);
    // Control: the same call signed by the owner goes through.
    let by_owner = [MockAuth {
        address: &f.owner,
        invoke: &open,
    }];
    assert_eq!(
        f.vote
            .mock_auths(&by_owner)
            .open_question(&question, &FRIDAY, &c1, &c2, &c3, &c4, &c5, &c6),
        1
    );
}

#[test]
fn t06_the_question_needs_words_and_at_most_200_bytes() {
    let f = Fixture::new();
    let two = ["Yes", "No"];
    assert_eq!(f.try_open("", FRIDAY, &two), Err(Ok(Error::QuestionEmpty)));
    assert_eq!(f.try_open("?", FRIDAY, &two), Ok(Ok(1)));
    // The numbers written out, so a changed limit fails here.
    let at_limit = long_text(200);
    let over = long_text(201);
    assert_eq!(f.try_open(&over, FRIDAY, &two), Err(Ok(Error::QuestionTooLong)));
    assert_eq!(f.try_open(&at_limit, FRIDAY, &two), Ok(Ok(2)));
    // Bytes, not letters: 100 two-byte letters are 200 bytes, 101 are too many.
    assert_eq!(f.try_open(&"ş".repeat(100), FRIDAY, &two), Ok(Ok(3)));
    assert_eq!(
        f.try_open(&"ş".repeat(101), FRIDAY, &two),
        Err(Ok(Error::QuestionTooLong))
    );
}

#[test]
fn t07_two_to_six_choices() {
    let f = Fixture::new();
    assert_eq!(f.try_open("Q", FRIDAY, &[]), Err(Ok(Error::TooFewChoices)));
    assert_eq!(f.try_open("Q", FRIDAY, &["Only one"]), Err(Ok(Error::TooFewChoices)));
    assert_eq!(f.try_open("Q", FRIDAY, &["A", "B"]), Ok(Ok(1)));
    assert_eq!(f.vote.question(&1).choices.len(), 2);
    assert_eq!(f.try_open("Q", FRIDAY, &["A", "B", "C", "D", "E", "F"]), Ok(Ok(2)));
    assert_eq!(f.vote.question(&2).choices.len(), MOST_CHOICES);
    assert_eq!(f.votes(2), [0, 0, 0, 0, 0, 0]);
}

#[test]
fn t08_choices_come_first_with_no_empty_one_between_them() {
    let f = Fixture::new();
    assert_eq!(
        f.try_open("Q", FRIDAY, &["A", "", "B"]),
        Err(Ok(Error::ChoiceAfterEmpty))
    );
    assert_eq!(
        f.try_open("Q", FRIDAY, &["", "A", "B"]),
        Err(Ok(Error::ChoiceAfterEmpty))
    );
    assert_eq!(
        f.try_open("Q", FRIDAY, &["A", "B", "", "", "", "C"]),
        Err(Ok(Error::ChoiceAfterEmpty))
    );
    assert_eq!(f.vote.question_count(), 0);
}

#[test]
fn t09_a_choice_has_at_most_80_bytes_and_is_never_repeated() {
    let f = Fixture::new();
    let at_limit = long_text(80);
    let over = long_text(81);
    assert_eq!(f.try_open("Q", FRIDAY, &["A", &over]), Err(Ok(Error::ChoiceTooLong)));
    assert_eq!(f.try_open("Q", FRIDAY, &["A", &at_limit]), Ok(Ok(1)));
    // Bytes, not letters: 40 two-byte letters are 80 bytes, 41 are too many.
    assert_eq!(f.try_open("Q", FRIDAY, &["A", &"ş".repeat(40)]), Ok(Ok(2)));
    assert_eq!(
        f.try_open("Q", FRIDAY, &["A", &"ş".repeat(41)]),
        Err(Ok(Error::ChoiceTooLong))
    );
    assert_eq!(
        f.try_open("Q", FRIDAY, &["A drone", "A robot arm", "A drone"]),
        Err(Ok(Error::ChoiceRepeated))
    );
    // A choice too long and not plain answers too long first.
    let long_with_space = std::format!(" {}", "a".repeat(80));
    assert_eq!(
        f.try_open("Q", FRIDAY, &["Yes", &long_with_space]),
        Err(Ok(Error::ChoiceTooLong))
    );
    // Different letters are different choices.
    assert_eq!(f.try_open("Q", FRIDAY, &["A drone", "a drone"]), Ok(Ok(3)));
}

#[test]
fn t10_the_end_is_after_now_and_at_most_90_days_away() {
    let f = Fixture::new();
    let two = ["Yes", "No"];
    assert_eq!(f.try_open("Q", START - 1, &two), Err(Ok(Error::EndNotAfterNow)));
    assert_eq!(f.try_open("Q", START, &two), Err(Ok(Error::EndNotAfterNow)));
    assert_eq!(f.try_open("Q", START + 1, &two), Ok(Ok(1)));
    let longest = START + LONGEST_VOTE_SECONDS;
    assert_eq!(f.try_open("Q", longest + 1, &two), Err(Ok(Error::EndTooFar)));
    assert_eq!(f.try_open("Q", longest, &two), Ok(Ok(2)));
    assert_eq!(f.try_open("Q", longest - 1, &two), Ok(Ok(3)));
    assert_eq!(f.try_open("Q", u64::MAX, &two), Err(Ok(Error::EndTooFar)));
    assert_eq!(LONGEST_VOTE_SECONDS, 90 * DAY);
}

#[test]
fn t11_a_vote_counts_once_and_the_ballot_shows_the_choice() {
    let f = Fixture::new();
    f.open_club_question();
    let ada = Address::generate(&f.env);
    let ben = Address::generate(&f.env);
    assert_eq!(f.vote.ballot(&1, &ada), None);
    f.vote.vote(&ada, &1, &2);
    f.vote.vote(&ben, &1, &2);
    f.vote.vote(&f.owner, &1, &3);
    assert_eq!(f.votes(1), [0, 2, 1]);
    assert_eq!(f.vote.ballot(&1, &ada), Some(2));
    assert_eq!(f.vote.ballot(&1, &f.owner), Some(3));
}

#[test]
fn t12_a_wallet_cannot_vote_a_second_time() {
    let f = Fixture::new();
    f.open_club_question();
    let ada = Address::generate(&f.env);
    f.vote.vote(&ada, &1, &1);
    assert_eq!(f.vote.try_vote(&ada, &1, &1), Err(Ok(Error::AlreadyVoted)));
    assert_eq!(f.vote.try_vote(&ada, &1, &2), Err(Ok(Error::AlreadyVoted)));
    assert_eq!(f.votes(1), [1, 0, 0]);
    assert_eq!(f.vote.ballot(&1, &ada), Some(1));
}

#[test]
fn t13_nobody_votes_at_or_after_the_end() {
    let f = Fixture::new();
    f.open_club_question();
    let early = Address::generate(&f.env);
    let on_time = Address::generate(&f.env);
    let late = Address::generate(&f.env);
    f.vote.vote(&early, &1, &1);
    f.env.ledger().set_timestamp(FRIDAY - 1);
    assert!(f.vote.question(&1).open);
    f.vote.vote(&on_time, &1, &1);
    f.env.ledger().set_timestamp(FRIDAY);
    assert!(!f.vote.question(&1).open);
    assert_eq!(f.vote.try_vote(&late, &1, &1), Err(Ok(Error::VotingEnded)));
    f.env.ledger().set_timestamp(FRIDAY + DAY);
    assert_eq!(f.vote.try_vote(&late, &1, &1), Err(Ok(Error::VotingEnded)));
    assert_eq!(f.votes(1), [2, 0, 0]);
    assert_eq!(f.vote.ballot(&1, &late), None);
}

#[test]
fn t14_nobody_votes_for_a_choice_not_on_the_list() {
    let f = Fixture::new();
    f.open_club_question();
    let ada = Address::generate(&f.env);
    assert_eq!(f.vote.try_vote(&ada, &1, &0), Err(Ok(Error::NoSuchChoice)));
    assert_eq!(f.vote.try_vote(&ada, &1, &4), Err(Ok(Error::NoSuchChoice)));
    assert_eq!(f.vote.try_vote(&ada, &1, &u32::MAX), Err(Ok(Error::NoSuchChoice)));
    assert_eq!(f.votes(1), [0, 0, 0]);
    // The last choice on the list is fine.
    f.vote.vote(&ada, &1, &3);
    assert_eq!(f.votes(1), [0, 0, 1]);
}

#[test]
fn t15_nobody_votes_on_a_question_that_does_not_exist() {
    let f = Fixture::new();
    let ada = Address::generate(&f.env);
    assert_eq!(f.vote.try_vote(&ada, &1, &1), Err(Ok(Error::NoSuchQuestion)));
    f.open_club_question();
    assert_eq!(f.vote.try_vote(&ada, &0, &1), Err(Ok(Error::NoSuchQuestion)));
    assert_eq!(f.vote.try_vote(&ada, &2, &1), Err(Ok(Error::NoSuchQuestion)));
    assert_eq!(f.vote.ballot(&2, &ada), None);
}

#[test]
fn t16_each_vote_is_the_voters_own_signed_call() {
    let f = Fixture::new();
    f.open_club_question();
    let ada = Address::generate(&f.env);
    let mallory = Address::generate(&f.env);
    let ada_votes = MockAuthInvoke {
        contract: &f.vote.address,
        fn_name: "vote",
        args: (&ada, 1u32, 2u32).into_val(&f.env),
        sub_invokes: &[],
    };
    // Signed by someone else: refused.
    let wrong_signer = [MockAuth {
        address: &mallory,
        invoke: &ada_votes,
    }];
    assert_eq!(
        f.vote.mock_auths(&wrong_signer).try_vote(&ada, &1, &2),
        Err(Err(InvokeError::Abort))
    );
    // Signed by the owner, for Ada: refused too. The owner cannot vote for anyone else.
    let by_owner = [MockAuth {
        address: &f.owner,
        invoke: &ada_votes,
    }];
    assert_eq!(
        f.vote.mock_auths(&by_owner).try_vote(&ada, &1, &2),
        Err(Err(InvokeError::Abort))
    );
    // Signed by nobody: refused.
    assert_eq!(
        f.vote.mock_auths(&[]).try_vote(&ada, &1, &2),
        Err(Err(InvokeError::Abort))
    );
    // Signed by Ada for another choice: refused. The signature covers the choice.
    let other_choice = MockAuthInvoke {
        contract: &f.vote.address,
        fn_name: "vote",
        args: (&ada, 1u32, 3u32).into_val(&f.env),
        sub_invokes: &[],
    };
    let ada_signs_other = [MockAuth {
        address: &ada,
        invoke: &other_choice,
    }];
    assert_eq!(
        f.vote.mock_auths(&ada_signs_other).try_vote(&ada, &1, &2),
        Err(Err(InvokeError::Abort))
    );
    assert_eq!(f.votes(1), [0, 0, 0]);
    // Control: signed by Ada for this vote, it goes through.
    let ada_signs = [MockAuth {
        address: &ada,
        invoke: &ada_votes,
    }];
    f.vote.mock_auths(&ada_signs).vote(&ada, &1, &2);
    assert_eq!(f.votes(1), [0, 1, 0]);
}

#[test]
fn t17_the_contract_cannot_vote_as_itself() {
    let f = Fixture::new();
    f.open_club_question();
    // Every signature is mocked, and still refused.
    assert_eq!(
        f.vote.try_vote(&f.vote.address, &1, &1),
        Err(Ok(Error::VoterIsContract))
    );
    assert_eq!(f.votes(1), [0, 0, 0]);
}

#[test]
fn t18_a_vote_emits_one_event_with_the_question_the_wallet_and_the_choice() {
    let f = Fixture::new();
    f.open_club_question();
    let ada = Address::generate(&f.env);
    f.vote.vote(&ada, &1, &3);
    assert_eq!(
        f.own_events(),
        vec![
            &f.env,
            (
                f.vote.address.clone(),
                vec![
                    &f.env,
                    Symbol::new(&f.env, "voted").into_val(&f.env),
                    1u32.into_val(&f.env),
                    ada.into_val(&f.env),
                ],
                3u32.into_val(&f.env),
            )
        ]
    );
    // A refused vote emits nothing.
    let _ = f.vote.try_vote(&ada, &1, &1);
    assert_eq!(f.own_events(), vec![&f.env]);
}

#[test]
fn t19_questions_are_separate_and_a_vote_reaches_only_the_named_one() {
    let f = Fixture::new();
    f.open_club_question();
    assert_eq!(f.try_open("Pizza on Friday?", START + 2 * DAY, &["Yes", "No"]), Ok(Ok(2)));
    assert_eq!(f.vote.question_count(), 2);
    let ada = Address::generate(&f.env);
    f.vote.vote(&ada, &2, &1);
    assert_eq!(f.votes(1), [0, 0, 0]);
    assert_eq!(f.votes(2), [1, 0]);
    // The same wallet still votes once on the other question.
    f.vote.vote(&ada, &1, &3);
    assert_eq!(f.votes(1), [0, 0, 1]);
    assert_eq!(f.vote.ballot(&1, &ada), Some(3));
    assert_eq!(f.vote.ballot(&2, &ada), Some(1));
    // The second ends first; the first still takes votes.
    f.env.ledger().set_timestamp(START + 2 * DAY);
    let ben = Address::generate(&f.env);
    assert_eq!(f.vote.try_vote(&ben, &2, &1), Err(Ok(Error::VotingEnded)));
    f.vote.vote(&ben, &1, &1);
    assert_eq!(f.votes(1), [1, 0, 1]);
    // After both ends anyone reads both results, with no signature at all.
    f.env.ledger().set_timestamp(FRIDAY + DAY);
    let read = f.vote.mock_auths(&[]).question(&1);
    assert!(!read.open);
    assert_eq!(read.votes, vec![&f.env, 1u32, 0, 1]);
    assert_eq!(f.vote.mock_auths(&[]).question(&2).votes, vec![&f.env, 1u32, 0]);
}

#[test]
fn t20_every_write_keeps_the_records_alive_through_the_end_plus_60_days() {
    let f = Fixture::new();
    let max = f.env.as_contract(&f.vote.address, || f.env.storage().max_ttl());
    let through = |ends_at: u64| -> u32 {
        let now = f.env.ledger().timestamp();
        let ledgers = (ends_at.max(now) + 60 * DAY - now).div_ceil(5);
        u32::try_from(ledgers).unwrap().min(max)
    };
    assert_eq!(RESULT_KEPT_SECONDS, 60 * DAY);
    // Publishing keeps the contract alive for 60 days.
    assert!(f.instance_ttl() >= through(START));

    f.open_club_question();
    let want = through(FRIDAY);
    assert!(want > through(START));
    assert!(f.persistent_ttl(&DataKey::Question(1)) >= want);
    assert!(f.persistent_ttl(&DataKey::Tally(1)) >= want);
    assert!(f.instance_ttl() >= want);

    // One day on, with two days of ledgers closed (ledgers came faster than
    // five seconds), the lifetimes fell short; a vote tops each one back up.
    f.env.ledger().set_timestamp(START + DAY);
    let after = f.env.ledger().sequence() + 2 * 17_280;
    f.env.ledger().set_sequence_number(after);
    let dropped = f.persistent_ttl(&DataKey::Tally(1));
    let ada = Address::generate(&f.env);
    f.vote.vote(&ada, &1, &1);
    let want = through(FRIDAY);
    assert!(dropped < want);
    assert!(f.persistent_ttl(&DataKey::Ballot(1, ada.clone())) >= want);
    assert!(f.persistent_ttl(&DataKey::Tally(1)) >= want);
    assert!(f.persistent_ttl(&DataKey::Question(1)) >= want);
    assert!(f.instance_ttl() >= want);

    // The longest vote: its records outlive its end by 60 days. 90 + 60 days
    // must fit the network's cap of about 180 days (3,110,400 ledgers, the kit's
    // figure); the test host's own cap is higher, so the figure is written out.
    let longest = f.env.ledger().timestamp() + LONGEST_VOTE_SECONDS;
    let id = f.try_open("Q", longest, &["A", "B"]).unwrap().unwrap();
    assert!(through(longest) <= 3_110_400, "90 days plus 60 must fit the network's cap");
    assert!(f.persistent_ttl(&DataKey::Question(id)) >= through(longest));
}

#[test]
fn t21_question_numbers_never_wrap() {
    let f = Fixture::new();
    f.env.as_contract(&f.vote.address, || {
        f.env
            .storage()
            .instance()
            .set(&DataKey::QuestionsOpened, &u32::MAX)
    });
    assert_eq!(
        f.try_open("Q", FRIDAY, &["A", "B"]),
        Err(Ok(Error::TooManyQuestions))
    );
    assert_eq!(f.vote.question_count(), u32::MAX);
}

#[test]
fn t22_a_question_and_its_choices_are_plain_text() {
    let f = Fixture::new();
    let two = ["Yes", "No"];
    let refused = [
        // ASCII: spaces at the ends, the whole control range up to 0x1f, and DEL.
        " Q", "Q ", " ", "Line\nbreak", "Tab\tin", "Bell\u{7}", "Q\r", "Esc\u{1b}x", "Q\u{1f}x", "Delete\u{7f}",
        // Unicode: C1 controls and the next-line mark, line and paragraph separators.
        "x\u{80}y", "x\u{9b}y", "A\u{85}drone", "Line\u{2028}break", "Para\u{2029}graph",
        // Spaces of other kinds at the ends.
        "A drone\u{a0}", "\u{3000}B", "\u{a0}", "B\u{2007}",
        // Invisible formatting characters, alone or inside a text.
        "\u{200b}", "A\u{200b} drone", "Soft\u{ad}hyphen", "\u{202e}enord A", "Mark\u{200f}", "Joiner\u{2060}x", "\u{feff}BOM",
        "Arabic\u{61c}mark", "Mongolian\u{180e}x", "Isolate\u{2066}x",
        // The top of each range, and more kinds of space at an end.
        "x\u{9f}y", "x\u{2064}", "x\u{206f}", "B\u{205f}", "B\u{200a}", "\u{2009}B", "B\u{1680}",
        // Blank-looking characters, alone.
        "\u{2800}", "\u{3164}", "\u{115f}", "\u{ffa0}", "x\u{fff9}y",
        // A joiner alone or at an end, each joiner at each end.
        "\u{200d}", "A\u{200d}", "\u{200c}A", "\u{200d}\u{200c}", "\u{200d}A", "A\u{200c}",
        // Every member of the small groups: the left-to-right mark, the fourth
        // Hangul filler, the other interlinear marks, the embeddings and the pop.
        "x\u{200e}y", "x\u{1160}y", "x\u{fffa}y", "x\u{fffb}y", "x\u{202a}y", "x\u{202b}y", "x\u{202c}y", "x\u{202d}y",
    ];
    for question in refused {
        assert_eq!(f.try_open(question, FRIDAY, &two), Err(Ok(Error::TextNotPlain)), "{question:?}");
    }
    for choice in [" A drone", "A drone ", "A\ndrone", " "] {
        assert_eq!(
            f.try_open("Q", FRIDAY, &["A robot arm", choice]),
            Err(Ok(Error::TextNotPlain)),
            "{choice:?}"
        );
    }
    // A trailing space can no longer make a second "A drone".
    assert_eq!(
        f.try_open("Q", FRIDAY, &["A drone", "A drone "]),
        Err(Ok(Error::TextNotPlain))
    );
    // Bytes that are not text, sent by a caller outside the app.
    let not_text = String::from_bytes(&f.env, &[0x41, 0xff, 0xfe]);
    let [c1, c2, c3, c4, c5, c6] = f.six(&["Yes", "No"]);
    assert_eq!(
        f.vote.try_open_question(&not_text, &FRIDAY, &c1, &c2, &c3, &c4, &c5, &c6),
        Err(Ok(Error::TextNotPlain))
    );
    assert_eq!(
        f.vote.try_open_question(&f.text("Q"), &FRIDAY, &c1, &not_text, &c3, &c4, &c5, &c6),
        Err(Ok(Error::TextNotPlain))
    );
    assert_eq!(f.vote.question_count(), 0);
    // The same refusals for a choice, in the second place and in the sixth.
    for choice in refused {
        assert_eq!(
            f.try_open("Q", FRIDAY, &["A", "B", "C", "D", "E", choice]),
            Err(Ok(Error::TextNotPlain)),
            "{choice:?}"
        );
    }
    // Spaces inside, Turkish letters and other scripts are plain.
    assert_eq!(
        f.try_open("Kulübün yeni projesi ne olsun?", FRIDAY, &["Robot kol", "İnsansız hava aracı", "Akıllı sera"]),
        Ok(Ok(1))
    );
    assert_eq!(
        f.try_open("Ποιο έργο;", FRIDAY, &["Робот", "无人机", "बगीचा", "A  drone", "Ünlü\u{a0}sera"]),
        Ok(Ok(2))
    );
    // A joiner inside a text: emoji (a coder, a rainbow flag), Persian and
    // Sinhala words; and the tag characters of a subdivision flag.
    assert_eq!(
        f.try_open(
            "\u{1f469}\u{200d}\u{1f4bb} Code night?",
            FRIDAY,
            &[
                "\u{1f3f3}\u{fe0f}\u{200d}\u{1f308}",
                "\u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645}",
                "\u{dc1}\u{dca}\u{200d}\u{dbb}\u{dd3}",
                "\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
            ]
        ),
        Ok(Ok(3))
    );
}

#[test]
fn t23_each_refusal_keeps_its_number() {
    // The page shows words by number, so a number never moves.
    let numbers = [
        (Error::OwnerIsContract, 900),
        (Error::QuestionEmpty, 901),
        (Error::QuestionTooLong, 902),
        (Error::TooFewChoices, 903),
        (Error::ChoiceAfterEmpty, 904),
        (Error::ChoiceTooLong, 905),
        (Error::ChoiceRepeated, 906),
        (Error::EndNotAfterNow, 907),
        (Error::EndTooFar, 908),
        (Error::NoSuchQuestion, 909),
        (Error::VotingEnded, 910),
        (Error::NoSuchChoice, 911),
        (Error::AlreadyVoted, 912),
        (Error::VoterIsContract, 913),
        (Error::TooManyQuestions, 914),
        (Error::CountOverflow, 915),
        (Error::TextNotPlain, 916),
    ];
    for (error, number) in numbers {
        assert_eq!(error as u32, number, "{error:?}");
    }
}

#[test]
fn t24_no_lifetime_passes_the_networks_cap() {
    // A network whose cap is above the 60 days the contract keeps at publish
    // (1,036,800 ledgers) but below the 150 days the longest vote needs
    // (2,592,000): every record is kept for the cap, and opening and voting work.
    // The host clamps a lifetime to the cap by itself, so this holds with or
    // without the contract's own cap line.
    let f = Fixture::new();
    f.env.ledger().with_mut(|ledger| ledger.max_entry_ttl = 2_000_000);
    let max = f.env.as_contract(&f.vote.address, || f.env.storage().max_ttl());
    assert!(max > 1_036_800 && max < 2_592_000);
    let longest = START + LONGEST_VOTE_SECONDS;
    let id = f.try_open("Q", longest, &["A", "B"]).unwrap().unwrap();
    assert_eq!(f.persistent_ttl(&DataKey::Question(id)), max);
    assert_eq!(f.persistent_ttl(&DataKey::Tally(id)), max);
    let ada = Address::generate(&f.env);
    f.vote.vote(&ada, &id, &1);
    assert_eq!(f.persistent_ttl(&DataKey::Ballot(id, ada)), max);
    assert_eq!(f.instance_ttl(), max);
}
