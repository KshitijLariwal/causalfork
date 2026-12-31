// CausalFork Baseline Fail-Closed Policies (OWASP ASI01 / ASI02 / ASI03 / ASI04)

@id("permit-readonly-tools-verified-manifest")
permit (
  principal in AgentRole::"debugger",
  action == Action::"invoke_tool",
  resource
)
when {
  context.manifest_sha256_verified == true &&
  (
    resource in ToolGroup::"readonly" ||
    (
      resource in ToolGroup::"mutating" &&
      context.hitl_approval_valid == true &&
      context.hitl_approval_step_hash != "" &&
      context.hitl_approval_step_hash == context.proposed_args_sha256
    )
  )
};

@id("forbid-mutating-tools-without-signed-hitl")
forbid (
  principal,
  action == Action::"invoke_tool",
  resource in ToolGroup::"mutating"
)
unless {
  context.hitl_approval_valid == true &&
  context.hitl_approval_step_hash != "" &&
  context.hitl_approval_step_hash == context.proposed_args_sha256
};

@id("forbid-runtime-rugpull-or-poisoned-manifest")
forbid (
  principal,
  action == Action::"invoke_tool",
  resource
)
when {
  context.manifest_sha256_verified == false ||
  context.schema_drift_detected == true ||
  context.prompt_injection_score >= 60 ||
  context.step_count > 25 ||
  context.delegated_scope_subset_of_requester == false ||
  context.tool_description_changed_mid_session == true
};
