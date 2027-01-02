package admin

import (
	"bytes"
	"html"
	"html/template"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func repoRootDirForTests(t *testing.T) string {
	t.Helper()
	_, filename, _, ok := runtime.Caller(0)
	require.True(t, ok)
	// filename is .../internal/admin/templates_test.go
	return filepath.Clean(filepath.Join(filepath.Dir(filename), "..", ".."))
}

func parseTemplatesForTests(t *testing.T) *template.Template {
	t.Helper()
	templateDir := filepath.Join(repoRootDirForTests(t), "web", "templates")
	s := &Server{assetVersion: "test"}
	tmpl := template.Must(template.New("").Funcs(s.templateFuncs()).ParseGlob(filepath.Join(templateDir, "*.html")))
	return template.Must(tmpl.ParseGlob(filepath.Join(templateDir, "*", "*.html")))
}

func TestEditTemplates_SendShownStatus(t *testing.T) {
	tmpl := parseTemplatesForTests(t)
	for _, page := range []string{"tokens/edit.html", "projects/edit.html"} {
		for _, active := range []bool{true, false} {
			var buf bytes.Buffer
			require.NoError(t, tmpl.ExecuteTemplate(&buf, page, map[string]any{
				"title":   "Edit",
				"active":  "tokens",
				"token":   &Token{ID: "tok-1", ProjectID: "1", IsActive: active},
				"project": &Project{ID: "1", Name: "Test Project", IsActive: active},
				"tokenID": "tok-1",
			}))
			assert.Contains(t, buf.String(), `<input type="hidden" name="was_active" value="`+strconv.FormatBool(active)+`">`, page)
		}
	}
}

func TestTokenEditTemplate_SendsShownLimit(t *testing.T) {
	tmpl := parseTemplatesForTests(t)
	for want, limit := range map[string]*int{"10": new(10), "": nil} {
		var buf bytes.Buffer
		require.NoError(t, tmpl.ExecuteTemplate(&buf, "tokens/edit.html", map[string]any{
			"token":   &Token{ID: "tok-1", ProjectID: "1", MaxRequests: limit},
			"project": &Project{ID: "1", Name: "Test Project"},
			"tokenID": "tok-1",
		}))
		assert.Contains(t, buf.String(), `<input type="hidden" name="was_max_requests" value="`+want+`">`)
	}
}

func TestTokensListTemplate_TotalResponsesServedIsSum(t *testing.T) {
	tmpl := parseTemplatesForTests(t)

	upstream := 12
	cacheHits := 34
	data := map[string]any{
		"title":        "Tokens",
		"active":       "tokens",
		"tokens":       []Token{{ID: "tok-1", Token: "secret", ProjectID: "1", IsActive: true, RequestCount: upstream, CacheHitCount: cacheHits, CreatedAt: time.Now()}},
		"pagination":   &Pagination{Page: 1, PageSize: 10, TotalItems: 1, TotalPages: 1},
		"projectId":    "",
		"projectNames": map[string]string{"1": "Test Project"},
		"now":          time.Now(),
		"currentTime":  time.Now(),
	}

	var buf bytes.Buffer
	require.NoError(t, tmpl.ExecuteTemplate(&buf, "tokens/list.html", data))

	for _, want := range []string{"Upstream 12", "Cached 34", "Total 46"} {
		assert.Contains(t, buf.String(), want)
	}
}

// TestLists_NameEachRow checks that each row links to its details and that each action names its row.
func TestLists_NameEachRow(t *testing.T) {
	tmpl := parseTemplatesForTests(t)
	render := func(page string, data map[string]any) string {
		data["pagination"] = &Pagination{}
		var buf bytes.Buffer
		require.NoError(t, tmpl.ExecuteTemplate(&buf, page, data))
		_, rows, found := strings.Cut(buf.String(), "<tbody>")
		require.True(t, found)
		return rows
	}
	actions := regexp.MustCompile(`<(?:a|button)[^>]* class="btn btn-outline[^>]*>`)
	label := regexp.MustCompile(` aria-label="([^"]*)"`)
	labels := func(body string) (got []string) {
		for _, tag := range actions.FindAllString(body, -1) {
			m := label.FindStringSubmatch(tag)
			require.NotNil(t, m, tag)
			got = append(got, html.UnescapeString(m[1]))
		}
		return got
	}
	const id, name = "b87dee9f-2c94-4ea1-a788-f2d81f170f1c", `A "B" <b>`
	past, future := time.Now().Add(-time.Hour), time.Now().Add(time.Hour)

	for _, tt := range []struct {
		token  Token
		action string
	}{
		{Token{IsActive: true, ExpiresAt: &future}, "Revoke token b87dee9f"},
		{Token{ExpiresAt: &future}, "Reactivate token b87dee9f"},
		{Token{IsActive: true, ExpiresAt: &past}, "Token b87dee9f is expired"},
		{Token{IsActive: true}, "Revoke token b87dee9f"},
		{Token{}, "Reactivate token b87dee9f"},
	} {
		tt.token.ID, tt.token.Token, tt.token.ProjectID = id, "sk-abcd****wxyz", "project-1"
		body := render("tokens/list.html", map[string]any{"tokens": []Token{tt.token}, "projectNames": map[string]string{"project-1": name}})
		assert.Regexp(t, `<a href="/tokens/`+id+`"[^>]*>b87dee9f</a>`, body)
		assert.NotRegexp(t, "sk-|abcd|wxyz", body, "the list shows a part of the token")
		assert.Equal(t, []string{"View project " + name, "Edit token b87dee9f", tt.action, "Generate new token for project " + name}, labels(body))
	}

	body := render("projects/list.html", map[string]any{"projects": []Project{{ID: "project-1", Name: name}}})
	assert.Contains(t, body, `<a href="/projects/project-1">`+html.EscapeString(name)+`</a>`)
	assert.Equal(t, []string{"View project " + name, "Edit project " + name, "Generate token for project " + name, "Revoke all tokens of project " + name}, labels(body))

	body = render("projects/list.html", map[string]any{"projects": []Project{{ID: "project-1"}}})
	assert.Contains(t, body, `<a href="/projects/project-1">project-1</a>`)
	assert.Contains(t, labels(body), "Edit project project-1")
	assert.Contains(t, body, `bulkRevokeTokens('project-1', 'project-1')`)
}

func TestTemplates_ExternalFilesHaveIntegrity(t *testing.T) {
	templateDir := filepath.Join(repoRootDirForTests(t), "web", "templates")
	tagRe := regexp.MustCompile(`(?i)<(script|link)\b[^>]*>`)
	addressRe := regexp.MustCompile(`(?i)\s(?:src|href)\s*=\s*["']?((?:https?:)?//[^"'\s>]+)`)
	integrityRe := regexp.MustCompile(`\sintegrity="(sha384-[A-Za-z0-9+/]{64})"`)

	hashes := map[string]string{}
	require.NoError(t, filepath.WalkDir(templateDir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		name, err := filepath.Rel(templateDir, path)
		if err != nil {
			return err
		}
		for _, match := range tagRe.FindAllStringSubmatch(string(content), -1) {
			tag := match[0]
			address := addressRe.FindStringSubmatch(tag)
			if address == nil {
				continue
			}
			if name == "login.html" {
				assert.NotEqual(t, "script", strings.ToLower(match[1]), "login.html loads an external script: %s", tag)
			}
			assert.Contains(t, tag, ` crossorigin="anonymous"`, name)
			integrity := integrityRe.FindStringSubmatch(tag)
			if !assert.NotNil(t, integrity, "%s: no SHA-384 integrity: %s", name, tag) {
				continue
			}
			if known, ok := hashes[address[1]]; ok {
				assert.Equal(t, known, integrity[1], "%s: another hash for %s", name, address[1])
			}
			hashes[address[1]] = integrity[1]
		}
		return nil
	}))
	require.NotEmpty(t, hashes, "no external file found")
}
