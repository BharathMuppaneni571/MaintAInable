package sample

// expect Server.Handle: cyc=5 cog=4 nest=2 sloc=14 params=2
func (s *Server) Handle(w Writer, r *Request) {
	for _, h := range s.handlers {
		if h.Match(r) {
			h.Serve(w, r)
			return
		}
	}
	switch r.Method {
	case "GET":
		s.get(w, r)
	case "POST":
		s.post(w, r)
	}
}

// expect Sum: cyc=1 cog=0 nest=0 sloc=3 params=3
func Sum(a, b int, c float64) float64 {
	return float64(a+b) + c
}
