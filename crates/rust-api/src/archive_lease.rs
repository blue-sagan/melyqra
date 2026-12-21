use uuid::Uuid;

/// True only when the supplied worker token is the token for the active lease.
pub fn lease_token_matches(current: Option<Uuid>, supplied: Uuid) -> bool {
    current == Some(supplied)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_archive_worker_cannot_use_a_replaced_lease() {
        let first = Uuid::parse_str("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa").unwrap();
        let replacement = Uuid::parse_str("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb").unwrap();

        assert!(lease_token_matches(Some(first), first));
        assert!(!lease_token_matches(Some(replacement), first));
        assert!(!lease_token_matches(None, first));
    }
}
