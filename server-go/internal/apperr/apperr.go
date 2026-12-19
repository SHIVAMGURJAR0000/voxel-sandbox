// Package apperr holds the errors the hub shows to API clients. Each one has a
// stable machine code, a message that is safe to display, and the HTTP status
// the API layer should answer with. Anything that is not an *Error is treated
// as an internal failure and never shown to the client.
package apperr

import "errors"

// Error is a client-facing error. Compare with errors.Is against the package
// level variables (they are pointers, so identity works).
type Error struct {
	Code    string
	Message string
	Status  int
}

func (e *Error) Error() string { return e.Message }

// New makes a client-facing error.
func New(status int, code, message string) *Error {
	return &Error{Code: code, Message: message, Status: status}
}

// As returns the client-facing error inside err, if there is one.
func As(err error) (*Error, bool) {
	var e *Error
	if errors.As(err, &e) {
		return e, true
	}
	return nil, false
}
