"""Run reviewed memory-only forwarding tests from an offline Cargo cache."""

import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]

# Keep exact names. Several adjacent tests open real loopback listeners.
# Check the executed count so renames cannot silently drop coverage.
PROTOCOL = (
    "link::tests::bounded_deadlines_leave_room_for_loss_recovery",
    "tunnel_mux::tests::adaptive_compressor_skips_incompressible_streams_and_reprobes",
    "tunnel_mux::tests::flow_credit_rejects_overgrant_without_mutating_the_window",
    "tunnel_mux::tests::mux_control_frames_roundtrip",
    "tunnel_mux::tests::mux_data_roundtrips_and_compresses_compressible_payloads",
    "tunnel_mux::tests::mux_rejects_unnegotiated_compression_bombs_and_invalid_frames",
    "tunnel_pair::tests::legacy_full_queue_applies_backpressure_without_losing_either_path",
    "tunnel_pair::tests::one_failed_dial_does_not_discard_a_viable_socket",
    "tunnel_pair::tests::unpaired_mux_open_remains_compatible",
    "tunnel_resume::tests::adapt_quickly_but_require_sustained_recovery",
    "tunnel_resume::tests::malformed_envelopes_do_not_change_stream_position",
    "tunnel_resume::tests::replay_log_has_independent_frame_and_byte_bounds",
)

AGENT = (
    "connection::forward_runtime::tests::only_a_live_lease_can_accept_repairs_and_failed_retries_cannot_renew_it",
    "connection::session_bandwidth::tests::shared_pacing_expires_and_ignores_idle_heartbeats",
    "tunnel_mux::resume_tests::both_paths_lost_after_delivery_before_ack_replay_once_in_order",
    "tunnel_mux::resume_tests::crossed_bursts_preserve_both_directions",
    "tunnel_mux::resume_tests::failed_repair_tickets_never_displace_working_paths_or_spin",
    "tunnel_mux::resume_tests::four_minute_data_outage_replays_the_queue_and_restores_bidirectional_progress",
    "tunnel_mux::resume_tests::hundred_alternating_repairs_and_a_full_outage_keep_the_original_mux",
    "tunnel_mux::resume_tests::lost_paths_with_unacked_data_cannot_wait_forever",
    "tunnel_mux::resume_tests::memory::reset_churn_does_not_grow_the_ready_rings",
    "tunnel_mux::resume_tests::memory::revocation_or_reset_during_dial_does_not_leak_a_request_or_permit",
    "tunnel_mux::resume_tests::memory::segmented_loss_preserves_events_during_an_eight_mib_transfer",
    "tunnel_mux::resume_tests::memory::simultaneous_cut_preserves_one_post_while_control_and_a_sibling_are_blocked",
    "tunnel_mux::resume_tests::repeated_immediate_eof_backs_off_without_blocking_the_live_copy",
    "tunnel_mux::resume_tests::virtual_day_of_two_second_rtt_with_one_third_write_retries",
)

HUB = (
    "agent_registry::tests::weak_link_stays_slow_until_the_same_deadline_as_the_socket",
    "agent_registry::tests::update_heartbeats_marks_slow_after_45s",
    "agent_registry::tests::update_heartbeats_does_not_revive_offline_agents",
    "agent_registry::tests::update_heartbeats_keeps_online_when_recent",
    "agent_registry::tests::update_heartbeats_offlines_agent_missing_90s",
    "agent_registry::tests::record_pong_promotes_slow_agent_to_online",
    "fwd::mux::scheduling_tests::cancelled_browser_leaves_one_shared_handshake_and_no_application_stream",
    "fwd::tests::transport_tests::queued_traffic_cannot_cross_generation_or_revoked_port",
    "fwd::pool::tests::idle_timer_closes_only_connections_still_in_the_pool",
    "fwd::tests::tickets_are_single_use_expiring_and_generation_bound",
    "fwd::tests::tunnel_refusals_are_generation_bound_and_preserve_the_untrusted_status",
    "fwd::mux::scheduling_tests::disconnected_lane_retains_sessions_but_waits_for_a_path_before_new_opens",
    "agent_registry::tests::data_activity_is_generation_scoped_and_watchdog_starts_cleanup",
    "agent_registry::tests::delayed_probe_replies_are_consumed_in_send_order_and_bounded",
    "fwd::tests::transport_tests::admission_queues_until_capacity_or_thirty_seconds_and_is_cancellable",
    "fwd::tests::transport_tests::saturated_downloads_leave_stream_slots_and_cancel_waiters_without_leaks",
    "fwd::body::tests::sse_is_not_buffered_recompressed_or_injected",
    "fwd::body::tests::streaming_media_types_bypass_proxy_buffering_and_browser_compression",
    "fwd::mux::scheduling_tests::control_pressure_fails_closed_instead_of_losing_a_reset",
    "fwd::mux::scheduling_tests::degraded_pair_is_renewed_after_its_last_stream_exits",
    "fwd::mux::scheduling_tests::implicit_stream_reserves_an_independent_lane_before_the_first_bulk_request",
    "fwd::mux::scheduling_tests::memory_discard_removes_all_pending_work_even_if_the_writer_is_blocked",
    "fwd::mux::scheduling_tests::memory_overgrant_resets_only_one_stream_and_cancellation_wakes_the_rest",
    "fwd::mux::scheduling_tests::paired_streaming_respects_rolling_upgrades_and_the_physical_socket_cap",
    "fwd::mux::scheduling_tests::warm_reuse_yields_only_to_a_ready_spare_of_the_same_generation",
)


def check(package, target, cases):
    command = [
        "cargo", "test", "--offline", "--locked", "--jobs", "1", "-p", package, *target,
        "--", "--exact", "--test-threads=1", "--nocapture", *cases,
    ]
    result = subprocess.run(command, cwd=ROOT, text=True, stdout=subprocess.PIPE)
    print(result.stdout, end="", flush=True)
    result.check_returncode()
    passed = re.findall(r"test result: ok[.] (\d+) passed", result.stdout)
    if passed != [str(len(cases))]:
        raise SystemExit(f"Expected all {len(cases)} reviewed {package} tests to pass")


if __name__ == "__main__":
    if hasattr(os, "nice"):
        os.nice(10)
    check("filebox-protocol", ["--lib", "--features", "tunnel-transport"], PROTOCOL)
    check("filebox-agent", ["--bin", "agent"], AGENT)
    check("filebox-hub", ["--bin", "hub"], HUB)
    print(f"Passed {len(PROTOCOL) + len(AGENT) + len(HUB)} in-memory tests")
