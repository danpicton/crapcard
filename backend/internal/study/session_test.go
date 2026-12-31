package study_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/danpicton/crapcard/internal/cards"
	"github.com/danpicton/crapcard/internal/srs"
	"github.com/danpicton/crapcard/internal/study"
)

// queueBody is the slice of the queue payload these tests read.
type queueBody struct {
	DeckID int64 `json:"deck_id"`
	Cards  []struct {
		CardID int64  `json:"card_id"`
		Reps   *int   `json:"reps"`
		State  string `json:"state"`
		Due    string `json:"due"`
	} `json:"cards"`
}

func (e *env) queue(t *testing.T, path string) queueBody {
	t.Helper()
	rec := e.serve(t, e.user, http.MethodGet, path, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s = %d %s", path, rec.Code, rec.Body.String())
	}
	var q queueBody
	if err := json.Unmarshal(rec.Body.Bytes(), &q); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return q
}

func TestAnswerRefusesAReviewOfAStateTheCardHasLeft(t *testing.T) {
	// A second tab, or an offline answer replayed after the original actually
	// arrived: both grade a card the client saw before it was last answered.
	// Counting them would schedule the card on reviews that never happened.
	e := newEnv(t)
	e.addNote(t, "ciao", "hello", false)
	q := e.queue(t, "/api/decks/"+itoa(e.deck)+"/study/queue")
	if q.Cards[0].Reps == nil || *q.Cards[0].Reps != 0 {
		t.Fatalf("reps = %v, want 0 on an unseen card", q.Cards[0].Reps)
	}
	path := "/api/cards/" + itoa(q.Cards[0].CardID) + "/answer"

	if rec := e.serve(t, e.user, http.MethodPost, path, `{"rating":4,"reps":0}`); rec.Code != http.StatusOK {
		t.Fatalf("first answer = %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.serve(t, e.user, http.MethodPost, path, `{"rating":1,"reps":0}`); rec.Code != http.StatusConflict {
		t.Fatalf("stale answer = %d, want 409", rec.Code)
	}

	card, _ := e.cards.Get(context.Background(), e.user, q.Cards[0].CardID)
	if card.State.Reps != 1 || card.State.State != srs.StateReview {
		t.Fatalf("state after a stale answer = %+v, want the first answer's", card.State)
	}
}

func TestAnswerReturnsWhatTheNextAnswerWouldDo(t *testing.T) {
	// A card that comes straight back needs labels for its new state.
	e := newEnv(t)
	e.addNote(t, "ciao", "hello", false)
	id := e.queue(t, "/api/decks/"+itoa(e.deck)+"/study/queue").Cards[0].CardID

	rec := e.serve(t, e.user, http.MethodPost, "/api/cards/"+itoa(id)+"/answer", `{"rating":1}`)
	var got struct {
		Reps     int `json:"reps"`
		Previews map[string]struct {
			Label string `json:"label"`
		} `json:"previews"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// Learning steps: 5m, 10m. A new card's would have been 1m, 5m.
	if got.Reps != 1 || got.Previews["again"].Label != "5m" || got.Previews["hard"].Label != "10m" {
		t.Fatalf("answer = %s", rec.Body.String())
	}
}

func TestQueueKeepsCardsWaitingOutALearningStep(t *testing.T) {
	// Leaving the study screen mid-loop — a reload, an edit — must not drop
	// the card just answered Again. It comes last, behind what is due now.
	e := newEnv(t)
	e.addNote(t, "ciao", "hello", false)
	e.addNote(t, "grazie", "thanks", false)
	path := "/api/decks/" + itoa(e.deck) + "/study/queue"
	first := e.queue(t, path).Cards[0].CardID
	noon := time.Now().UTC().Truncate(24 * time.Hour).Add(12 * time.Hour)
	h := cards.HorizonAt(noon, 0)

	if _, err := e.svc.Answer(context.Background(), e.user, first, srs.RatingAgain, h); err != nil {
		t.Fatal(err)
	}
	q, err := e.svc.DeckQueue(context.Background(), e.user, e.deck, h)
	if err != nil {
		t.Fatal(err)
	}
	if len(q.Cards) != 2 || q.Cards[1].CardID != first {
		t.Fatalf("queue has %d cards, want the learning card last", len(q.Cards))
	}
	if !q.Cards[1].Due.Equal(noon.Add(time.Minute)) {
		t.Fatalf("due = %v, want a minute after noon", q.Cards[1].Due)
	}

	// Still the case with nothing else left, on the landing screen too.
	if _, err := e.svc.Answer(context.Background(), e.user, q.Cards[0].CardID, srs.RatingEasy, h); err != nil {
		t.Fatal(err)
	}
	q, err = e.svc.QueueAnywhere(context.Background(), e.user, h)
	if err != nil || len(q.Cards) != 1 || q.Cards[0].CardID != first {
		t.Fatalf("landing queue = %+v, %v; want the learning card", q, err)
	}

	// Suspended and buried cards sit this out like any other.
	if err := e.svc.SetSuspended(context.Background(), e.user, first, true, ""); err != nil {
		t.Fatal(err)
	}
	if q, _ = e.svc.DeckQueue(context.Background(), e.user, e.deck, h); len(q.Cards) != 0 {
		t.Fatalf("a suspended learning card was queued")
	}
}

func TestQueueLeavesTomorrowsLearningStepsForTomorrow(t *testing.T) {
	e := newEnv(t)
	e.addNote(t, "ciao", "hello", false)
	id := e.queue(t, "/api/decks/"+itoa(e.deck)+"/study/queue").Cards[0].CardID
	late := time.Now().UTC().Truncate(24 * time.Hour).Add(24*time.Hour - 30*time.Second)
	h := cards.HorizonAt(late, 0)

	if _, err := e.svc.Answer(context.Background(), e.user, id, srs.RatingAgain, h); err != nil {
		t.Fatal(err)
	}
	q, err := e.svc.DeckQueue(context.Background(), e.user, e.deck, h)
	if err != nil || len(q.Cards) != 0 {
		t.Fatalf("queue = %+v, %v; want empty", q, err)
	}
}

func TestUndoTakesBackTheNamedCard(t *testing.T) {
	// The session undoes its own last answer, not whatever another device
	// happened to answer since.
	e := newEnv(t)
	e.addNote(t, "ciao", "hello", false)
	e.addNote(t, "grazie", "thanks", false)
	q := e.queue(t, "/api/decks/"+itoa(e.deck)+"/study/queue")
	mine, theirs := q.Cards[0].CardID, q.Cards[1].CardID
	for _, id := range []int64{mine, theirs} {
		e.serve(t, e.user, http.MethodPost, "/api/cards/"+itoa(id)+"/answer", `{"rating":4}`)
	}

	rec := e.serve(t, e.user, http.MethodPost, "/api/study/undo", `{"card_id":`+itoa(mine)+`}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("undo = %d %s", rec.Code, rec.Body.String())
	}
	a, _ := e.cards.Get(context.Background(), e.user, mine)
	b, _ := e.cards.Get(context.Background(), e.user, theirs)
	if a.State.Reps != 0 || b.State.Reps != 1 {
		t.Fatalf("reps = %d and %d, want only the named card undone", a.State.Reps, b.State.Reps)
	}

	// Nothing left on that card; the other one is untouched.
	rec = e.serve(t, e.user, http.MethodPost, "/api/study/undo", `{"card_id":`+itoa(mine)+`}`)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("second undo = %d, want 204", rec.Code)
	}
}

func TestReasonLengthIsCountedInCharacters(t *testing.T) {
	// The form allows 2000 characters; an accented one is still one.
	e := newEnv(t)
	e.addNote(t, "ciao", "hello", false)
	id := e.queue(t, "/api/decks/"+itoa(e.deck)+"/study/queue").Cards[0].CardID
	body := `{"flagged":true,"suspended":true,"reason":"` + strings.Repeat("è", study.MaxReasonLen) + `"}`
	for _, action := range []string{"flag", "suspend"} {
		rec := e.serve(t, e.user, http.MethodPost, "/api/cards/"+itoa(id)+"/"+action, body)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s = %d %s", action, rec.Code, rec.Body.String())
		}
	}
}
