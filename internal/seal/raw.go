package seal

// OpenRaw opens one data frame like Open but keeps trailing zero bytes.
// Use it for binary payloads such as update archive chunks. There zero
// bytes are data, and senders add no padding.
func (s *Session) OpenRaw(frame []byte) ([]byte, error) {
	return s.recv.open(frame)
}
