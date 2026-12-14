from evaluation.clinician_exercise import session_result


def test_unobserved_outcomes_stay_missing_and_hesitations_do_not_score():
    result = session_result("chart", [{"event":"rise", "seconds":0.0},
                                      {"event":"hesitation", "seconds":3.5, "note":"searched Notes"}], 6)
    assert result["outcomes_met"] == 1 and not result["all_three_met"]
    assert result["seconds_to_observed_outcomes"] == {"rise":0.0, "remaining":None, "source":None}


def test_all_observed_outcomes_complete_the_task():
    results = [{"event":key, "seconds":i+1} for i,key in enumerate(("source","remaining","rise"))]
    assert session_result("copilot",results,4)["all_three_met"]
